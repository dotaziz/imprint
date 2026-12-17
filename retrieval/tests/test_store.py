import re
import zlib

import numpy as np
import pytest
from fastapi.testclient import TestClient

from imprint_retrieval import chunking
from imprint_retrieval.app import create_app
from imprint_retrieval.readonly import QueryError, ReadOnlyStore
from imprint_retrieval.search import Scope, Searcher
from imprint_retrieval.store import Store


class WordEmbedder:
    """Bag-of-words vectors: enough meaning for tests without loading a model."""

    name, dims, query_prompt = "test-words", 256, "Query: "

    def count_tokens(self, text):
        return len(text.split())

    def _vector(self, text):
        vector = np.zeros(self.dims, dtype=np.float32)
        for word in re.findall(r"[a-z]+", text.lower()):
            vector[zlib.crc32(word.encode()) % self.dims] += 1
        norm = np.linalg.norm(vector)
        return vector / norm if norm else vector

    def embed_queries(self, texts):
        return np.stack([self._vector(t) for t in texts])

    def embed_documents(self, texts, batch_size=8):
        return np.stack([self._vector(t) for t in texts])


class FakeReranker:
    name = "fake-reranker"

    def score(self, query, passages, batch_size=4):
        terms = set(query.lower().split())
        return [len(terms & set(p.lower().split())) / max(len(terms), 1) for p in passages]


def filler(topic, n):
    return " ".join(f"{topic} sentence {i} about {topic}." for i in range(n))


BOOK = [(1, filler("gardening", 60)), (2, filler("volcano", 60)), (3, "The Krakatoa eruptions were heard far away.")]


def section(s, mark_id, ordinal, pages, document_id="book"):
    """A mark and the section it closes, as Imprint's server sends them."""
    s.put_mark({"id": mark_id, "documentId": document_id, "fromPage": pages[0][0], "toPage": pages[-1][0], "createdAt": f"2026-12-12T1{ordinal}:00:00Z"})
    s.put_section({"id": mark_id, "documentId": document_id, "ordinal": ordinal, "fromPage": pages[0][0], "toPage": pages[-1][0],
                   "pages": [{"page": page, "text": text} for page, text in pages]})


def page_chunks(s, document_id="book"):
    return [dict(r) for r in s.db.execute("SELECT id, from_page, to_page, embedding IS NOT NULL AS embedded FROM chunks WHERE document_id = ? AND kind = 'page' ORDER BY id",
                                          (document_id,))]


@pytest.fixture
def store(tmp_path):
    path = str(tmp_path / "search.sqlite")
    s = Store(path, WordEmbedder())
    s.put_document("book", "Field notes", BOOK, course_id="area", workspace_id="ws")
    s.put_learning({"id": "L1", "documentId": "book", "fromPage": 1, "toPage": 1, "title": "Garden soil", "summary": "Compost feeds the garden.",
                    "points": [{"text": "Compost matters.", "quote": "gardening", "page": 1}], "tags": ["gardening"]})
    section(s, "M1", 1, BOOK[:1])
    section(s, "M2", 2, BOOK[1:])
    s.settle()
    yield s, path
    s.close()


def test_chunks_follow_paragraphs_and_keep_pages():
    count = lambda t: len(t.split())
    spans = chunking.chunk_pages([(1, filler("a", 40)), (2, filler("b", 40))], count, size=60, overlap=9)
    assert len(spans) > 2
    assert all(count(s.text) <= 60 for s in spans)
    assert all(s.from_page == s.to_page for s in spans), "a page break is a paragraph break, so chunks stay within pages here"
    assert [s.from_page for s in spans] == sorted(s.from_page for s in spans)
    assert chunking.chunk_pages([(1, "x"), (2, "y"), (3, "z")], count, {3}) == [chunking.PageSpan(0, 1, 2, "x\n\ny"), chunking.PageSpan(1, 3, 3, "z")]
    assert chunking.chunk_text("   ", count) == []


def test_writer_indexes_embeds_and_rechunks(store):
    s, _ = store
    [status] = s.status()
    assert status["status"] == "ready" and status["chunks"] == status["embedded"] > 3
    s.put_document("book", "Field notes", [(1, "Only one page now.")], course_id="area", workspace_id="ws")
    assert page_chunks(s) == [] and s.state()["sections"] == [], "new pages drop the sections until Imprint sends them again"
    section(s, "M1", 1, [(1, "Only one page now.")])
    assert len(page_chunks(s)) == 1
    s.delete_document("book")
    assert s.db.execute("SELECT count(*) FROM chunks").fetchone()[0] == 0
    assert s.db.execute("SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH 'compost'").fetchone()[0] == 0


def test_agents_read_directly_with_embed_and_fts(store):
    _, path = store
    reader = ReadOnlyStore(path, WordEmbedder(), FakeReranker())
    result = reader.query("SELECT c.from_page, 1 - vec_distance_cosine(c.embedding, embed(?)) AS similarity FROM chunks c WHERE c.kind = 'page' ORDER BY similarity DESC LIMIT 1", ["volcano"])
    assert result["columns"] == ["from_page", "similarity"] and result["rows"][0][0] == 2
    exact = reader.query("SELECT c.to_page FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid WHERE chunks_fts MATCH '\"krakatoa eruptions\"'")
    assert exact["rows"] == [[3]]
    assert reader.query("SELECT embedding FROM chunks LIMIT 1")["rows"][0][0] == "<vector: 256 float32>"
    reranked = reader.query("WITH top AS (SELECT text FROM chunks LIMIT 5) SELECT rerank('compost garden', text) AS s FROM top ORDER BY s DESC LIMIT 1")
    assert reranked["rows"][0][0] >= 0
    assert reader.query("SELECT id FROM chunks", max_rows=2)["truncated"] is True
    assert reader.query("SELECT learning_id, count(*) FROM learning_chunks GROUP BY learning_id")["rows"][0][1] >= 3
    schema = reader.schema()
    assert schema["model"]["name"] == "test-words" and schema["counts"]["chunks_embedded"] > 0 and "embed(text)" in schema["functions"]


@pytest.mark.parametrize("sql", [
    "DELETE FROM chunks",
    "UPDATE chunks SET text = 'x'",
    "INSERT INTO meta VALUES ('a', 'b')",
    "DROP TABLE chunks",
    "CREATE TABLE x (a)",
    "ATTACH DATABASE ':memory:' AS other",
    "PRAGMA query_only = 0",
    "SELECT load_extension('x')",
    "SELECT 1; DELETE FROM chunks",
    "WITH x AS (SELECT 1) DELETE FROM chunks",
])
def test_agents_cannot_write(store, sql):
    s, path = store
    before = s.db.execute("SELECT count(*) FROM chunks").fetchone()[0]
    with pytest.raises(QueryError):
        ReadOnlyStore(path, WordEmbedder(), None).query(sql)
    assert s.db.execute("SELECT count(*) FROM chunks").fetchone()[0] == before


def test_runaway_queries_stop(store, monkeypatch):
    _, path = store
    monkeypatch.setattr("imprint_retrieval.readonly.MAX_SECONDS", 0.2)
    with pytest.raises(QueryError, match="stopped"):
        ReadOnlyStore(path, WordEmbedder(), None).query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n")


def test_search_modes_scope_and_rerank(store):
    _, path = store
    searcher = Searcher(path, WordEmbedder(), FakeReranker())
    text = searcher.search("krakatoa eruption", Scope(), mode="text")
    assert [h["to_page"] for h in text] == [3] and "`Krakatoa` `eruptions`" in text[0]["matched"] and "`" not in text[0]["text"]
    assert searcher.search("zzzz", Scope(), mode="vector") == []
    hybrid = searcher.search("volcano", Scope(workspace_id="ws"), mode="hybrid", limit=3)
    assert hybrid and all(h["from_page"] == 2 for h in hybrid)
    assert searcher.search("volcano", Scope(workspace_id="other")) == []
    assert all(h["from_page"] == 1 for h in searcher.search("gardening", Scope(mark_ids=["M1"])))
    assert searcher.search("gardening", Scope(mark_ids=[])) == []
    own = searcher.search("compost garden", Scope(learning_ids=["L1"]), limit=20)
    assert {"learning", "point"} <= {h["kind"] for h in own}
    reranked = searcher.search("compost garden", Scope(), mode="hybrid", rerank=10, limit=1)
    assert reranked[0]["learning_id"] == "L1"


def test_http_needs_the_token_and_keeps_writes_to_imprint(tmp_path):
    app = create_app(str(tmp_path / "s.sqlite"), WordEmbedder(), FakeReranker(), "write-secret", "read-secret", start_worker=False)
    client = TestClient(app)
    assert client.get("/schema").status_code == 401
    write, auth = {"Authorization": "Bearer write-secret"}, {"Authorization": "Bearer read-secret"}
    document = {"title": "T", "pages": [{"page": 1, "text": "Basalt is cooled lava."}, {"page": 2, "text": "Granite cools slowly underground."}]}
    read = {"documentId": "d", "ordinal": 1, "fromPage": 1, "toPage": 1, "pages": [{"page": 1, "text": "Basalt is cooled lava."}]}
    assert client.put("/write/documents/d", json=document, headers=auth).status_code == 401
    assert client.put("/write/sections/m", json=read, headers=write).status_code == 404
    assert client.put("/write/documents/d", json=document, headers=write).status_code == 202
    assert client.put("/write/sections/m", json=read, headers=auth).status_code == 401
    assert client.put("/write/sections/m", json=read, headers=write).status_code == 202
    app.state.store.settle()
    hits = client.post("/search", json={"query": "basalt lava", "mode": "hybrid"}, headers=auth).json()["hits"]
    assert hits[0]["document_title"] == "T" and hits[0]["section_ordinal"] == 1 and hits[0]["section_id"] == "m"
    assert client.post("/search", json={"query": "granite", "mode": "text"}, headers=auth).json()["hits"] == [], "unmarked pages are not searchable"
    assert client.get("/write/state", headers=write).json()["sections"][0]["ordinal"] == 1
    assert client.post("/query", json={"sql": "SELECT count(*) FROM chunks"}, headers=auth).json()["rows"] == [[1]]
    refused = client.post("/query", json={"sql": "DELETE FROM chunks"}, headers=auth)
    assert refused.status_code == 400 and "read-only" in refused.json()["detail"]


def test_repeated_text_keeps_its_own_page():
    count = lambda text: len(text.split())
    spans = chunking.chunk_pages([(1, "one two three four five six seven eight nine ten"), (2, "six seven eight nine ten")], count, size=10, overlap=0)
    assert [(s.from_page, s.to_page) for s in spans] == [(1, 1), (2, 2)]
    overlapping = chunking.chunk_pages([(1, " ".join(f"w{i % 7}" for i in range(40))), (2, " ".join(f"w{i % 7}" for i in range(40)))], count, size=12, overlap=4)
    assert [s.from_page for s in overlapping] == sorted(s.from_page for s in overlapping)
    assert overlapping[-1].to_page == 2


@pytest.mark.parametrize("sql", [
    "SELECT length(randomblob(300000000))",
    "SELECT length(zeroblob(300000000))",
    "SELECT length(printf('%.*c', 300000000, 'x'))",
    "SELECT hex(text) FROM chunks",
    "SELECT replace(text, 'a', text) FROM chunks",
])
def test_agent_queries_cannot_allocate_without_bound(store, sql):
    _, path = store
    with pytest.raises(QueryError):
        ReadOnlyStore(path, WordEmbedder(), FakeReranker()).query(sql)


def test_model_calls_have_a_budget(store):
    _, path = store
    reader = ReadOnlyStore(path, WordEmbedder(), FakeReranker())
    with pytest.raises(QueryError, match="embed"):
        reader.query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30) SELECT embed('question ' || i) FROM n")
    with pytest.raises(QueryError, match="rerank"):
        reader.query("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60) SELECT rerank('q', 'p' || i) FROM n")
    assert reader.query("SELECT count(*) FROM chunks WHERE vec_distance_cosine(embedding, embed('gardening')) < 2")["rows"][0][0] > 0


def test_failed_batches_are_set_aside_and_recover(tmp_path):
    class Flaky(WordEmbedder):
        broken = True

        def embed_documents(self, texts, batch_size=8):
            if self.broken and any("volcano" in t for t in texts):
                raise RuntimeError("model fell over")
            return super().embed_documents(texts)

    embedder = Flaky()
    path = str(tmp_path / "s.sqlite")
    s = Store(path, embedder, batch=1)
    for document_id, text in (("ok", "Gardening with compost."), ("bad", "A volcano erupts.")):
        s.put_document(document_id, document_id, [(1, text)])
        section(s, f"m-{document_id}", 1, [(1, text)], document_id)
    s.settle()
    status = {d["id"]: d for d in s.status()}
    assert status["ok"]["status"] == "ready" and status["bad"]["status"] == "failed"
    s.close()
    embedder.broken = False
    s = Store(path, embedder, batch=1)
    s.settle()
    assert {d["id"]: d["status"] for d in s.status()} == {"ok": "ready", "bad": "ready"}
    s.close()


def test_a_new_model_cuts_and_embeds_everything_again(tmp_path):
    path = str(tmp_path / "s.sqlite")
    s = Store(path, WordEmbedder())
    pages = [(1, filler("gardening", 30))]
    s.put_document("d", "T", pages)
    section(s, "m", 1, pages, "d")
    s.put_learning({"id": "L", "documentId": "d", "fromPage": 1, "toPage": 1, "title": "Soil", "summary": "Compost.", "points": []})
    s.settle()
    s.close()

    class Coarser(WordEmbedder):
        name = "test-words-2"

        def count_tokens(self, text):
            return 2 * len(text.split())

    s = Store(path, Coarser())
    assert s.state()["sections"] == [] and page_chunks(s, "d") == [], "sections are sent again by Imprint and cut anew"
    rows = s.db.execute("SELECT count(*), sum(embedding IS NULL) FROM chunks").fetchone()
    assert rows[0] > 0 and rows[1] == rows[0]
    section(s, "m", 1, pages, "d")
    s.settle()
    assert s.status()[0]["status"] == "ready" and len(page_chunks(s, "d")) > 0
    s.close()


def test_only_marked_sections_are_chunked_and_each_section_is_its_own_unit(tmp_path):
    path = str(tmp_path / "s.sqlite")
    s = Store(path, WordEmbedder())
    s.put_document("book", "Field notes", BOOK)
    s.settle()
    assert page_chunks(s) == [] and s.db.execute("SELECT count(*) FROM pages").fetchone()[0] == 3
    assert s.status()[0]["status"] == "ready"

    section(s, "M1", 1, BOOK[:1])
    section(s, "M2", 2, BOOK[1:])
    s.settle()
    first = page_chunks(s)
    assert first and all(row["embedded"] for row in first)
    assert {r["section_id"] for r in s.db.execute("SELECT section_id FROM chunks WHERE kind = 'page'")} == {"M1", "M2"}

    s.put_section({"id": "M2", "documentId": "book", "ordinal": 5, "fromPage": 2, "toPage": 3, "pages": [{"page": p, "text": t} for p, t in BOOK[1:]]})
    assert page_chunks(s) == first, "the same text under a new number keeps its chunks and embeddings"
    assert s.db.execute("SELECT ordinal FROM sections WHERE id = 'M2'").fetchone()[0] == 5

    s.put_section({"id": "M2", "documentId": "book", "ordinal": 2, "fromPage": 2, "toPage": 2, "toOffset": 20, "pages": [{"page": 2, "text": BOOK[1][1][:20]}]})
    m1 = [r["id"] for r in s.db.execute("SELECT id FROM chunks WHERE section_id = 'M1'")]
    assert [r["id"] for r in page_chunks(s) if r["id"] not in m1] != [r["id"] for r in first if r["id"] not in m1]
    assert s.db.execute("SELECT max(to_page) FROM chunks WHERE section_id = 'M2'").fetchone()[0] == 2

    s.put_mark({"id": "R", "documentId": "book", "fromPage": 1, "toPage": 1, "createdAt": "2026-12-12T12:00:00Z"})
    linked = {r[0] for r in s.db.execute("SELECT chunk_id FROM mark_chunks WHERE mark_id = 'R'")}
    assert linked == set(m1), "a reread mark has no section of its own: it links the page chunks on its pages"
    assert {r[0] for r in s.db.execute("SELECT chunk_id FROM mark_chunks WHERE mark_id = 'M1'")} == set(m1)

    s.delete_section("M2")
    assert s.db.execute("SELECT count(*) FROM chunks WHERE section_id = 'M2'").fetchone()[0] == 0
    assert s.db.execute("SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH 'krakatoa'").fetchone()[0] == 0
    assert [x["id"] for x in s.state()["sections"]] == ["M1"]
    s.close()


def test_whole_resource_chunks_from_before_sections_go_on_start(tmp_path):
    path = str(tmp_path / "s.sqlite")
    s = Store(path, WordEmbedder())
    s.put_document("book", "Field notes", BOOK)
    section(s, "M1", 1, BOOK[:1])
    s.db.execute("INSERT INTO chunks (document_id, kind, ordinal, from_page, to_page, text, created_at) VALUES ('book', 'page', 0, 2, 3, 'old volcano chunk', 'x')")
    s.put_annotations("book", [{"id": "a", "page": 3, "text": "Ask about Krakatoa"}])
    s.close()
    s = Store(path, WordEmbedder())
    kept = s.db.execute("SELECT kind, section_id FROM chunks ORDER BY kind").fetchall()
    assert [(r["kind"], r["section_id"]) for r in kept] == [("annotation", None), ("page", "M1")]
    assert s.db.execute("SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH 'old'").fetchone()[0] == 0
    s.close()


def test_an_unchanged_annotation_keeps_its_embedding_and_hits_carry_their_section(store):
    s, path = store
    s.put_annotations("book", [{"id": "a", "page": 3, "text": "Ask about Krakatoa"}, {"id": "b", "page": 1, "quote": "gardening", "text": "Try this"}])
    s.settle()
    before = {r["annotation_id"]: r["id"] for r in s.db.execute("SELECT id, annotation_id FROM chunks WHERE kind = 'annotation'")}
    s.put_annotations("book", [{"id": "a", "page": 3, "text": "Ask about Krakatoa"}, {"id": "b", "page": 1, "quote": "gardening", "text": "Try that"}])
    after = s.db.execute("SELECT id, annotation_id, ordinal, embedding IS NOT NULL AS embedded FROM chunks WHERE kind = 'annotation' ORDER BY ordinal").fetchall()
    assert [(r["annotation_id"], r["ordinal"]) for r in after] == [("a", 0), ("b", 1)]
    assert after[0]["id"] == before["a"] and after[0]["embedded"]
    assert after[1]["id"] != before["b"] and not after[1]["embedded"]
    s.settle()
    hits = Searcher(path, WordEmbedder(), None).search("krakatoa", Scope(), mode="text", limit=10)
    assert {(h["kind"], h["section_ordinal"]) for h in hits} == {("page", 2), ("annotation", 2)}


def test_search_respects_page_bounds(store):
    _, path = store
    hits = Searcher(path, WordEmbedder(), None).search("volcano krakatoa gardening", Scope(kinds=["page"], from_page=3, to_page=3), mode="hybrid", limit=20)
    assert hits and all(h["from_page"] <= 3 <= h["to_page"] for h in hits)


def test_every_schema_example_runs(store):
    s, path = store
    reader = ReadOnlyStore(path, WordEmbedder(), FakeReranker())
    s.put_learning({"id": "L2", "documentId": "book", "fromPage": 2, "toPage": 3, "title": "Volcanoes", "summary": "Krakatoa erupted loudly.",
                    "points": [], "tags": []})
    s.settle()
    [chunk] = s.db.execute("SELECT id FROM chunks WHERE kind = 'page' AND from_page = 2 LIMIT 1").fetchone()
    params = {"q": "volcano eruptions", "terms": '"krakatoa" OR "volcano"', "doc": "book", "mark": "M2", "learning": "L1", "chunk": chunk, "p": 2}
    schema = reader.schema()
    assert all(f":{name}" in schema["parameters"] for name in params)
    for name, sql in schema["examples"].items():
        used = {key: value for key, value in params.items() if re.search(rf":{key}\b", sql)}
        result = reader.query(sql, used)
        assert result["rows"], name
