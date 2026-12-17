"""The search store and its only writer. Imprint's server sends every change; the agents read the same file through readonly.py.
Only what the learner has read is chunked and embedded: each "I got here" mark's section. The rest of a resource's pages are kept as text."""

import hashlib
import json
import sqlite3
import threading
from datetime import UTC, datetime

import numpy as np
import sqlite_vec

from . import chunking
from .models import Embedder

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, course_id TEXT, workspace_id TEXT, page_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', model TEXT, chunking INTEGER, fingerprint TEXT, error TEXT, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pages (document_id TEXT NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL, section_start INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (document_id, page));
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL, kind TEXT NOT NULL, ordinal INTEGER NOT NULL,
  from_page INTEGER NOT NULL, to_page INTEGER NOT NULL, text TEXT NOT NULL,
  learning_id TEXT, annotation_id TEXT, thread_id TEXT, section_id TEXT, embedding BLOB, embed_error TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS chunks_document ON chunks (document_id, kind, ordinal);
CREATE INDEX IF NOT EXISTS chunks_learning ON chunks (learning_id);
CREATE INDEX IF NOT EXISTS chunks_thread ON chunks (thread_id);
CREATE INDEX IF NOT EXISTS chunks_pending ON chunks (id) WHERE embedding IS NULL;
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, content='chunks', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN INSERT INTO chunks_fts (rowid, text) VALUES (new.id, new.text); END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN INSERT INTO chunks_fts (chunks_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE OF text ON chunks BEGIN
  INSERT INTO chunks_fts (chunks_fts, rowid, text) VALUES ('delete', old.id, old.text); INSERT INTO chunks_fts (rowid, text) VALUES (new.id, new.text); END;
CREATE TABLE IF NOT EXISTS learnings (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, from_page INTEGER NOT NULL, to_page INTEGER NOT NULL,
  title TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS marks (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, from_page INTEGER NOT NULL, to_page INTEGER NOT NULL,
  created_at TEXT NOT NULL, time_zone TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sections (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, ordinal INTEGER NOT NULL, from_page INTEGER NOT NULL, to_page INTEGER NOT NULL,
  from_offset INTEGER NOT NULL, to_offset INTEGER NOT NULL, digest TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS sections_document ON sections (document_id, ordinal);
"""

# After the columns they use exist; dropped and made again so an older store gets the current definitions.
VIEWS = """
CREATE INDEX IF NOT EXISTS chunks_section ON chunks (section_id);
DROP VIEW IF EXISTS learning_chunks;
CREATE VIEW learning_chunks AS
  SELECT l.id AS learning_id, c.id AS chunk_id FROM learnings l JOIN chunks c ON c.document_id = l.document_id
  WHERE c.learning_id = l.id OR (c.kind IN ('page', 'annotation') AND c.from_page <= l.to_page AND c.to_page >= l.from_page);
DROP VIEW IF EXISTS mark_chunks;
CREATE VIEW mark_chunks AS
  SELECT m.id AS mark_id, c.id AS chunk_id FROM marks m JOIN chunks c ON c.document_id = m.document_id
  WHERE c.from_page <= m.to_page AND c.to_page >= m.from_page
    AND (c.kind != 'page' OR c.section_id = m.id OR NOT EXISTS (SELECT 1 FROM sections s WHERE s.id = m.id));
DROP VIEW IF EXISTS chunk_sections;
CREATE VIEW chunk_sections AS
  SELECT c.id AS chunk_id, s.id AS section_id, s.ordinal FROM chunks c JOIN sections s ON s.id = c.section_id
  UNION ALL
  SELECT c.id, s.id, s.ordinal FROM chunks c JOIN sections s ON s.document_id = c.document_id AND s.from_page <= c.to_page AND s.to_page >= c.from_page
  WHERE c.section_id IS NULL;
"""

# The one section a chunk is shown in: a page chunk's own; any other chunk's by most pages shared, the earlier on a tie.
SECTION_OF = """(SELECT s.id FROM sections s WHERE s.document_id = c.document_id AND (s.id = c.section_id OR (c.section_id IS NULL AND s.from_page <= c.to_page AND s.to_page >= c.from_page))
  ORDER BY min(s.to_page, c.to_page) - max(s.from_page, c.from_page) DESC, s.ordinal LIMIT 1)"""

KINDS = ("page", "annotation", "learning", "point", "thread")


def now() -> str:
    return datetime.now(UTC).isoformat()


def connect(path: str, readonly: bool = False) -> sqlite3.Connection:
    uri = f"file:{path}?mode=ro" if readonly else f"file:{path}"
    db = sqlite3.connect(uri, uri=True, check_same_thread=False, isolation_level=None)
    db.enable_load_extension(True)
    sqlite_vec.load(db)
    db.enable_load_extension(False)
    db.row_factory = sqlite3.Row
    return db


class Store:
    """One writer connection behind a lock; a worker thread embeds chunks whose embedding is still empty."""

    def __init__(self, path: str, embedder: Embedder, batch: int = 8):
        self.path, self.embedder, self.batch = path, embedder, batch
        self.fingerprint = json.dumps({"model": embedder.name, "dimensions": embedder.dims, "query_prompt": embedder.query_prompt,
                                       "chunking": chunking.VERSION, "tokens": chunking.CHUNK_TOKENS, "overlap": chunking.OVERLAP_TOKENS}, sort_keys=True)
        self.db = connect(path)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA busy_timeout=5000")
        self._drop_reusable_ids()
        self.db.executescript(SCHEMA)
        self._add_columns()
        self.lock = threading.RLock()
        self.wake = threading.Event()
        self.stopped = False
        self.worker: threading.Thread | None = None
        self._describe()
        self._migrate()

    def _add_columns(self) -> None:
        for table, column, kind in (("documents", "fingerprint", "TEXT"), ("chunks", "embed_error", "TEXT"), ("chunks", "section_id", "TEXT")):
            if column not in {r["name"] for r in self.db.execute(f"PRAGMA table_info({table})")}:
                self.db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
        self.db.executescript(VIEWS)

    def _describe(self) -> None:
        settings = {"model": self.embedder.name, "dimensions": str(self.embedder.dims), "chunking": str(chunking.VERSION),
                    "chunk_tokens": str(chunking.CHUNK_TOKENS), "overlap_tokens": str(chunking.OVERLAP_TOKENS),
                    "query_prompt": self.embedder.query_prompt, "distance": "cosine (vectors are unit length)", "fingerprint": self.fingerprint}
        with self._tx():
            for key, value in settings.items():
                self.db.execute("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", (key, value))
            # Failed batches are retried once per start.
            self.db.execute("UPDATE chunks SET embed_error = NULL WHERE embed_error IS NOT NULL")

    def _drop_reusable_ids(self) -> None:
        """Chunk ids must never be reused, since agents and saved questions keep them. An index built before that rule is
        dropped whole; Imprint's server notices the empty store and sends everything again."""
        row = self.db.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunks'").fetchone()
        if row and "AUTOINCREMENT" not in row[0]:
            for view in [r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type = 'view'")]:
                self.db.execute(f'DROP VIEW "{view}"')
            for table in ("chunks_fts", "chunks", "sections", "marks", "learnings", "pages", "documents"):
                self.db.execute(f"DROP TABLE IF EXISTS {table}")

    def _migrate(self) -> None:
        """Page chunks cut from a whole resource (before sections) go. Each resource carries the fingerprint it was indexed with;
        on another one, its sections go (Imprint's server sends them again, to be cut anew) and its other chunks are embedded again."""
        with self._tx():
            self.db.execute("DELETE FROM chunks WHERE kind = 'page' AND section_id IS NULL")
            for (document_id,) in self.db.execute("SELECT id FROM documents WHERE fingerprint IS NOT ?", (self.fingerprint,)).fetchall():
                self._drop_sections(document_id)
                self.db.execute("UPDATE chunks SET embedding = NULL WHERE document_id = ?", (document_id,))
                self.db.execute("UPDATE documents SET chunking = ?, fingerprint = ?, status = 'pending', error = NULL, updated_at = ? WHERE id = ?",
                                (chunking.VERSION, self.fingerprint, now(), document_id))

    class _Tx:
        def __init__(self, db: sqlite3.Connection):
            self.db = db

        def __enter__(self):
            self.db.execute("BEGIN IMMEDIATE")

        def __exit__(self, kind, *_):
            self.db.execute("ROLLBACK" if kind else "COMMIT")

    def _tx(self):
        return self._Tx(self.db)

    # Writes, called only by Imprint's server.

    def _spans(self, pages: list[tuple[int, str]], starts: set[int]) -> list[chunking.PageSpan]:
        return chunking.chunk_pages(pages, self.embedder.count_tokens, starts)

    def _drop_sections(self, document_id: str) -> None:
        self.db.execute("DELETE FROM chunks WHERE section_id IN (SELECT id FROM sections WHERE document_id = ?)", (document_id,))
        self.db.execute("DELETE FROM sections WHERE document_id = ?", (document_id,))

    def put_document(self, document_id: str, title: str, pages: list[tuple[int, str]], course_id: str | None = None,
                     workspace_id: str | None = None, section_starts: list[int] | None = None) -> None:
        """Pages are kept as text, not chunked. New pages drop the resource's sections: Imprint's server sends them again, cut from these pages."""
        starts = set(section_starts or [])
        with self.lock, self._tx():
            self.db.execute("""INSERT INTO documents (id, title, course_id, workspace_id, page_count, status, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)
              ON CONFLICT (id) DO UPDATE SET title = excluded.title, course_id = excluded.course_id, workspace_id = excluded.workspace_id,
              page_count = excluded.page_count, updated_at = excluded.updated_at""",
                            (document_id, title, course_id, workspace_id, len(pages), now()))
            self.db.execute("DELETE FROM pages WHERE document_id = ?", (document_id,))
            self.db.executemany("INSERT INTO pages (document_id, page, text, section_start) VALUES (?, ?, ?, ?)",
                                [(document_id, page, text, int(page in starts)) for page, text in pages])
            self._drop_sections(document_id)
            self.db.execute("UPDATE documents SET chunking = ?, fingerprint = ?, status = 'pending', error = NULL, updated_at = ? WHERE id = ?",
                            (chunking.VERSION, self.fingerprint, now(), document_id))
        self.wake.set()

    def put_section(self, section: dict) -> None:
        """One reading section, keyed by its mark: its pages, already cut at the marks, become its page chunks. The same text
        under a new number keeps its chunks and embeddings."""
        document_id = section["documentId"]
        pages = [(p["page"], p["text"]) for p in section["pages"]]
        digest = hashlib.sha256(json.dumps(pages, ensure_ascii=False).encode()).hexdigest()
        with self.lock:
            if not self.db.execute("SELECT 1 FROM documents WHERE id = ?", (document_id,)).fetchone():
                raise KeyError(document_id)
            held = self.db.execute("SELECT document_id, digest FROM sections WHERE id = ?", (section["id"],)).fetchone()
            starts = {r["page"] for r in self.db.execute("SELECT page FROM pages WHERE document_id = ? AND section_start = 1 AND page BETWEEN ? AND ?",
                                                         (document_id, section["fromPage"], section["toPage"]))}
        same = held is not None and held["document_id"] == document_id and held["digest"] == digest
        spans = None if same else self._spans(pages, starts)
        with self.lock, self._tx():
            self.db.execute("""INSERT INTO sections (id, document_id, ordinal, from_page, to_page, from_offset, to_offset, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (id) DO UPDATE SET document_id = excluded.document_id, ordinal = excluded.ordinal, from_page = excluded.from_page, to_page = excluded.to_page,
              from_offset = excluded.from_offset, to_offset = excluded.to_offset, digest = excluded.digest""",
                            (section["id"], document_id, section["ordinal"], section["fromPage"], section["toPage"], section.get("fromOffset", 0), section.get("toOffset", 0), digest))
            if spans is None:
                return
            self.db.execute("DELETE FROM chunks WHERE section_id = ?", (section["id"],))
            self.db.executemany("INSERT INTO chunks (document_id, kind, ordinal, from_page, to_page, text, section_id, created_at) VALUES (?, 'page', ?, ?, ?, ?, ?, ?)",
                                [(document_id, s.ordinal, s.from_page, s.to_page, s.text, section["id"], now()) for s in spans])
            if spans:
                self._pending(document_id)
        self.wake.set()

    def delete_section(self, section_id: str) -> None:
        with self.lock, self._tx():
            self.db.execute("DELETE FROM chunks WHERE section_id = ?", (section_id,))
            self.db.execute("DELETE FROM sections WHERE id = ?", (section_id,))

    def _pending(self, document_id: str) -> None:
        self.db.execute("UPDATE documents SET status = 'pending', error = NULL, updated_at = ? WHERE id = ?", (now(), document_id))

    def place_document(self, document_id: str, title: str, course_id: str | None, workspace_id: str | None) -> None:
        with self.lock:
            self.db.execute("UPDATE documents SET title = ?, course_id = ?, workspace_id = ?, updated_at = ? WHERE id = ?", (title, course_id, workspace_id, now(), document_id))

    def delete_document(self, document_id: str) -> None:
        with self.lock, self._tx():
            for table, column in (("chunks", "document_id"), ("pages", "document_id"), ("learnings", "document_id"), ("marks", "document_id"), ("sections", "document_id"), ("documents", "id")):
                self.db.execute(f"DELETE FROM {table} WHERE {column} = ?", (document_id,))

    def put_learning(self, learning: dict) -> None:
        """The summary becomes one learning chunk and each key point a point chunk, on the pages they cover."""
        with self.lock, self._tx():
            self.db.execute("""INSERT INTO learnings (id, document_id, from_page, to_page, title, tags, revision) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (id) DO UPDATE SET document_id = excluded.document_id, from_page = excluded.from_page, to_page = excluded.to_page,
              title = excluded.title, tags = excluded.tags, revision = excluded.revision""",
                            (learning["id"], learning["documentId"], learning["fromPage"], learning["toPage"], learning["title"],
                             json.dumps(learning.get("tags", [])), learning.get("revision", 1)))
            self.db.execute("DELETE FROM chunks WHERE learning_id = ?", (learning["id"],))
            rows = [("learning", 0, learning["fromPage"], learning["toPage"], f"{learning['title']}\n\n{learning['summary']}")]
            rows += [("point", i, p["page"], p["page"], f"{p['text']}\n“{p.get('quote', '')}”") for i, p in enumerate(learning.get("points", []))]
            self.db.executemany("INSERT INTO chunks (document_id, kind, ordinal, from_page, to_page, text, learning_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                                [(learning["documentId"], kind, ordinal, a, b, text, learning["id"], now()) for kind, ordinal, a, b, text in rows])
            self._pending(learning["documentId"])
        self.wake.set()

    def delete_learning(self, learning_id: str) -> None:
        with self.lock, self._tx():
            self.db.execute("DELETE FROM chunks WHERE learning_id = ?", (learning_id,))
            self.db.execute("DELETE FROM learnings WHERE id = ?", (learning_id,))

    def put_annotations(self, document_id: str, annotations: list[dict]) -> None:
        """One chunk per annotation with words; an unchanged one (same words, same page) keeps its embedding."""
        wanted = []
        for a in annotations:
            quote, note = (a.get("quote") or "").strip(), (a.get("text") or "").strip()
            words = "\n".join(part for part in (f"“{quote}”" if quote else "", note) if part)
            if words:
                wanted.append((a["id"], a["page"], words))
        with self.lock, self._tx():
            held = {}
            for r in self.db.execute("SELECT id, annotation_id, from_page, text FROM chunks WHERE document_id = ? AND kind = 'annotation'", (document_id,)).fetchall():
                key = (r["annotation_id"], r["from_page"], r["text"])
                if key in held or key not in wanted:
                    self.db.execute("DELETE FROM chunks WHERE id = ?", (r["id"],))
                else:
                    held[key] = r["id"]
            added = False
            for ordinal, key in enumerate(wanted):
                if key in held:
                    self.db.execute("UPDATE chunks SET ordinal = ? WHERE id = ?", (ordinal, held[key]))
                else:
                    self.db.execute("INSERT INTO chunks (document_id, kind, ordinal, from_page, to_page, text, annotation_id, created_at) VALUES (?, 'annotation', ?, ?, ?, ?, ?, ?)",
                                    (document_id, ordinal, key[1], key[1], key[2], key[0], now()))
                    added = True
            if added:
                self._pending(document_id)
        self.wake.set()

    def put_thread(self, thread_id: str, document_id: str, page: int, text: str) -> None:
        """Unchanged words and place keep the embedding."""
        with self.lock, self._tx():
            same = self.db.execute("SELECT 1 FROM chunks WHERE thread_id = ? AND text = ? AND document_id = ? AND from_page = ?", (thread_id, text, document_id, page)).fetchone()
            if same:
                return
            self.db.execute("DELETE FROM chunks WHERE thread_id = ?", (thread_id,))
            self.db.execute("INSERT INTO chunks (document_id, kind, ordinal, from_page, to_page, text, thread_id, created_at) VALUES (?, 'thread', 0, ?, ?, ?, ?, ?)",
                            (document_id, page, page, text, thread_id, now()))
            self._pending(document_id)
        self.wake.set()

    def delete_thread(self, thread_id: str) -> None:
        with self.lock:
            self.db.execute("DELETE FROM chunks WHERE thread_id = ?", (thread_id,))

    def put_mark(self, mark: dict) -> None:
        with self.lock:
            self.db.execute("""INSERT INTO marks (id, document_id, from_page, to_page, created_at, time_zone) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (id) DO UPDATE SET document_id = excluded.document_id, from_page = excluded.from_page, to_page = excluded.to_page,
              created_at = excluded.created_at, time_zone = excluded.time_zone""",
                            (mark["id"], mark["documentId"], mark["fromPage"], mark["toPage"], mark["createdAt"], mark.get("timeZone", "UTC")))

    def delete_mark(self, mark_id: str) -> None:
        with self.lock:
            self.db.execute("DELETE FROM marks WHERE id = ?", (mark_id,))

    def status(self) -> list[dict]:
        with self.lock:
            rows = self.db.execute("""SELECT d.id, d.status, d.error, d.updated_at,
                (SELECT count(*) FROM chunks c WHERE c.document_id = d.id) AS chunks,
                (SELECT count(*) FROM chunks c WHERE c.document_id = d.id AND c.embedding IS NOT NULL) AS embedded FROM documents d""").fetchall()
            return [dict(r) for r in rows]

    def state(self) -> dict:
        """What the store holds, for Imprint's server to reconcile against its library."""
        with self.lock:
            q = lambda sql: [dict(r) for r in self.db.execute(sql)]
            return {
                "documents": q("SELECT id, title, course_id AS courseId, workspace_id AS workspaceId, page_count AS pageCount, status FROM documents"),
                "learnings": q("SELECT id, revision FROM learnings"),
                "marks": q("SELECT id, document_id AS documentId, from_page AS fromPage, to_page AS toPage FROM marks"),
                "sections": q("SELECT id, document_id AS documentId, ordinal, from_page AS fromPage, to_page AS toPage, from_offset AS fromOffset, to_offset AS toOffset FROM sections"),
                "threads": q("SELECT thread_id AS id, text FROM chunks WHERE kind = 'thread'"),
                "annotations": q("SELECT document_id AS documentId, group_concat(text, char(31)) AS texts FROM (SELECT document_id, text FROM chunks WHERE kind = 'annotation' ORDER BY ordinal) GROUP BY document_id"),
            }

    # Embedding.

    def embed_pending(self) -> int:
        """Embeds chunks still without a vector. A batch that fails is set aside with its error, so the rest keep moving;
        its resource reads failed while any of its chunks wait on that error, and ready once everything is embedded."""
        done = 0
        while not self.stopped:
            with self.lock:
                rows = self.db.execute("SELECT id, document_id, text FROM chunks WHERE embedding IS NULL AND embed_error IS NULL ORDER BY id LIMIT ?", (self.batch,)).fetchall()
            if not rows:
                break
            try:
                vectors = self.embedder.embed_documents([r["text"] for r in rows])
                error = None
            except Exception as failure:
                vectors, error = None, str(failure)[:500] or type(failure).__name__
            if self.stopped:
                break
            with self.lock, self._tx():
                for i, row in enumerate(rows):
                    if error is None:
                        self.db.execute("UPDATE chunks SET embedding = ? WHERE id = ? AND text = ?", (np.asarray(vectors[i], dtype=np.float32).tobytes(), row["id"], row["text"]))
                    else:
                        self.db.execute("UPDATE chunks SET embed_error = ? WHERE id = ? AND text = ?", (error, row["id"], row["text"]))
            done += 0 if error else len(rows)
        if not self.stopped:
            with self.lock, self._tx():
                self.db.execute("""UPDATE documents SET status = 'failed', error = (SELECT embed_error FROM chunks c WHERE c.document_id = documents.id AND c.embed_error IS NOT NULL LIMIT 1)
                  WHERE EXISTS (SELECT 1 FROM chunks c WHERE c.document_id = documents.id AND c.embed_error IS NOT NULL)""")
                self.db.execute("""UPDATE documents SET status = 'ready', model = ?, error = NULL
                  WHERE NOT EXISTS (SELECT 1 FROM chunks c WHERE c.document_id = documents.id AND c.embedding IS NULL)""", (self.embedder.name,))
        return done

    def start(self) -> None:
        def run():
            while not self.stopped:
                self.wake.wait()
                self.wake.clear()
                if not self.stopped:
                    self.embed_pending()

        self.worker = threading.Thread(target=run, name="embed", daemon=True)
        self.worker.start()
        self.wake.set()

    def settle(self) -> None:
        """For tests and the eval: embed everything pending now, on this thread."""
        self.embed_pending()

    def close(self, timeout: float = 30.0) -> None:
        """Stop the worker, let its current batch finish, then close."""
        self.stopped = True
        self.wake.set()
        if self.worker and self.worker is not threading.current_thread():
            self.worker.join(timeout)
        with self.lock:
            self.db.close()
