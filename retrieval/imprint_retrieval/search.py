"""Ready-made search for the tutor's search_materials: meaning, keyword, or both fused by rank, then optionally reranked.
Text hits keep the source text in text and the highlighted words in matched."""

import re
from dataclasses import dataclass, field

import numpy as np

from .models import Embedder, Reranker
from .store import SECTION_OF, connect

MIN_SIMILARITY = 0.2
RRF_K = 60
POOL = 50


@dataclass
class Scope:
    course_id: str | None = None
    workspace_id: str | None = None
    document_id: str | None = None
    kinds: list[str] = field(default_factory=list)
    learning_ids: list[str] | None = None
    mark_ids: list[str] | None = None
    from_page: int | None = None
    to_page: int | None = None

    def sql(self) -> tuple[str, list] | None:
        if (self.learning_ids is not None and not self.learning_ids) or (self.mark_ids is not None and not self.mark_ids):
            return None
        where, params = ["1 = 1"], []
        for column, value in (("d.course_id", self.course_id), ("d.workspace_id", self.workspace_id), ("c.document_id", self.document_id)):
            if value:
                where.append(f"{column} = ?")
                params.append(value)
        if self.from_page is not None:
            where.append("c.to_page >= ?")
            params.append(self.from_page)
        if self.to_page is not None:
            where.append("c.from_page <= ?")
            params.append(self.to_page)
        if self.kinds:
            where.append(f"c.kind IN ({','.join('?' * len(self.kinds))})")
            params += self.kinds
        if self.learning_ids:
            where.append(f"c.id IN (SELECT chunk_id FROM learning_chunks WHERE learning_id IN ({','.join('?' * len(self.learning_ids))}))")
            params += self.learning_ids
        if self.mark_ids:
            where.append(f"c.id IN (SELECT chunk_id FROM mark_chunks WHERE mark_id IN ({','.join('?' * len(self.mark_ids))}))")
            params += self.mark_ids
        return " AND ".join(where), params


COLUMNS = ("c.id, c.document_id, d.title AS document_title, d.course_id, d.workspace_id, c.kind, c.from_page, c.to_page, c.text, c.learning_id, "
           "c.annotation_id, c.thread_id, (SELECT group_concat(mark_id) FROM mark_chunks mc WHERE mc.chunk_id = c.id) AS mark_ids, "
           "s.id AS section_id, s.ordinal AS section_ordinal")
# Each hit with the reading section it lies in, if any.
JOINS = f"JOIN documents d ON d.id = c.document_id LEFT JOIN sections s ON s.id = {SECTION_OF}"


def words(query: str) -> list[str]:
    return re.findall(r"[\w]+", query, flags=re.UNICODE)


class Searcher:
    def __init__(self, path: str, embedder: Embedder, reranker: Reranker | None):
        self.path, self.embedder, self.reranker = path, embedder, reranker

    def vector(self, query: str, scope: Scope, limit: int, min_similarity: float = MIN_SIMILARITY) -> list[dict]:
        found = scope.sql()
        if found is None:
            return []
        where, params = found
        vector = self.embedder.embed_queries([query])[0]
        db = connect(self.path, readonly=True)
        try:
            rows = db.execute(f"""SELECT * FROM (SELECT {COLUMNS}, 1 - vec_distance_cosine(c.embedding, ?) AS score FROM chunks c {JOINS}
              WHERE c.embedding IS NOT NULL AND {where}) WHERE score >= ? ORDER BY score DESC, id ASC LIMIT ?""",
                              [np.asarray(vector, dtype=np.float32).tobytes(), *params, min_similarity, limit]).fetchall()
        finally:
            db.close()
        return [dict(r) for r in rows]

    def text(self, query: str, scope: Scope, limit: int) -> list[dict]:
        found = scope.sql()
        terms = words(query)
        if found is None or not terms:
            return []
        where, params = found
        # Any word may match and BM25 ranks by how many and how rare: requiring every word of a question finds almost nothing.
        match = " OR ".join('"' + term.replace('"', '""') + '"' for term in terms)
        db = connect(self.path, readonly=True)
        try:
            rows = db.execute(f"""SELECT {COLUMNS}, highlight(chunks_fts, 0, '`', '`') AS matched, -bm25(chunks_fts) AS score
              FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid {JOINS}
              WHERE chunks_fts MATCH ? AND {where} ORDER BY score DESC, c.id ASC LIMIT ?""", [match, *params, limit]).fetchall()
        finally:
            db.close()
        return [dict(r) for r in rows]

    def search(self, query: str, scope: Scope, limit: int = 10, mode: str = "hybrid", rerank: int = 0, min_similarity: float = MIN_SIMILARITY) -> list[dict]:
        """hybrid fuses both lists by reciprocal rank (k=60); rerank > 0 re-scores that many fused candidates with the reranker."""
        pool = max(limit, rerank, POOL if mode == "hybrid" else limit)
        if mode == "vector":
            hits = self.vector(query, scope, pool, min_similarity)
        elif mode == "text":
            hits = self.text(query, scope, pool)
        else:
            fused: dict[int, dict] = {}
            for ranked in (self.vector(query, scope, pool, min_similarity), self.text(query, scope, pool)):
                for rank, hit in enumerate(ranked):
                    entry = fused.setdefault(hit["id"], {**hit, "score": 0.0})
                    entry["score"] += 1 / (RRF_K + rank + 1)
                    if hit.get("matched"):
                        entry["matched"] = hit["matched"]
            hits = sorted(fused.values(), key=lambda h: (-h["score"], h["id"]))
        if rerank and self.reranker and hits:
            short = hits[:rerank]
            scores = self.reranker.score(query, [h["text"] for h in short])
            hits = sorted(({**h, "score": s} for h, s in zip(short, scores, strict=True)), key=lambda h: (-h["score"], h["id"]))
        return [{**h, "mark_ids": h["mark_ids"].split(",") if h.get("mark_ids") else []} for h in hits[:limit]]
