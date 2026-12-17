"""HTTP on 127.0.0.1 with bearer tokens. /write/* is for Imprint's server; /search, /query and /schema are what the agents read through."""

import hmac
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from .models import Embedder, Reranker
from .readonly import MAX_ROWS, QueryError, ReadOnlyStore
from .search import Scope, Searcher
from .store import Store


class Page(BaseModel):
    page: int
    text: str


class DocumentIn(BaseModel):
    title: str
    courseId: str | None = None
    workspaceId: str | None = None
    pages: list[Page]
    sectionStarts: list[int] = []


class PlacementIn(BaseModel):
    title: str
    courseId: str | None = None
    workspaceId: str | None = None


class PointIn(BaseModel):
    text: str
    quote: str = ""
    page: int


class LearningIn(BaseModel):
    documentId: str
    fromPage: int
    toPage: int
    title: str
    summary: str
    points: list[PointIn] = []
    tags: list[str] = []
    revision: int = 1


class AnnotationIn(BaseModel):
    id: str
    page: int
    quote: str | None = None
    text: str | None = None


class ThreadIn(BaseModel):
    documentId: str
    page: int
    text: str


class MarkIn(BaseModel):
    documentId: str
    fromPage: int
    toPage: int
    createdAt: str
    timeZone: str = "UTC"


class SectionIn(BaseModel):
    documentId: str
    ordinal: int = Field(ge=1)
    fromPage: int
    toPage: int
    fromOffset: int = 0
    toOffset: int = 0
    pages: list[Page]


class SearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    mode: Literal["hybrid", "vector", "text"] = "hybrid"
    limit: int = Field(10, ge=1, le=50)
    rerank: int = Field(0, ge=0, le=50)
    courseId: str | None = None
    workspaceId: str | None = None
    documentId: str | None = None
    kinds: list[str] = []
    learningIds: list[str] | None = None
    markIds: list[str] | None = None
    minSimilarity: float = Field(0.2, ge=0, le=1)
    fromPage: int | None = Field(None, ge=0)
    toPage: int | None = Field(None, ge=0)


class QueryIn(BaseModel):
    sql: str = Field(min_length=1, max_length=20_000)
    params: list | dict | None = None
    maxRows: int = Field(MAX_ROWS, ge=1, le=MAX_ROWS)


def create_app(db_path: str, embedder: Embedder, reranker: Reranker | None, write_token: str, read_token: str, start_worker: bool = True) -> FastAPI:
    """Two tokens: the write token is Imprint's server alone; the read token is all an agent's tool ever holds."""
    if not write_token or not read_token or write_token == read_token:
        raise ValueError("Give distinct, non-empty write and read tokens.")
    store = Store(db_path, embedder)
    reader = ReadOnlyStore(db_path, embedder, reranker)
    searcher = Searcher(db_path, embedder, reranker)
    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        store.close()

    app = FastAPI(title="imprint-retrieval", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.store = store
    if start_worker:
        store.start()

    def bearer(authorization: str, token: str) -> bool:
        return hmac.compare_digest(authorization.encode(), f"Bearer {token}".encode())

    def writer(authorization: str = Header("")):
        if not bearer(authorization, write_token):
            raise HTTPException(401, "Unauthorized.")

    def reader_or_writer(authorization: str = Header("")):
        if not (bearer(authorization, read_token) or bearer(authorization, write_token)):
            raise HTTPException(401, "Unauthorized.")

    guard = [Depends(writer)]
    read_guard = [Depends(reader_or_writer)]

    @app.put("/write/documents/{document_id}", dependencies=guard, status_code=202)
    def put_document(document_id: str, body: DocumentIn):
        store.put_document(document_id, body.title, [(p.page, p.text) for p in body.pages], body.courseId, body.workspaceId, body.sectionStarts)
        return {"ok": True}

    @app.patch("/write/documents/{document_id}", dependencies=guard)
    def place_document(document_id: str, body: PlacementIn):
        store.place_document(document_id, body.title, body.courseId, body.workspaceId)
        return {"ok": True}

    @app.delete("/write/documents/{document_id}", dependencies=guard)
    def delete_document(document_id: str):
        store.delete_document(document_id)
        return {"ok": True}

    @app.put("/write/documents/{document_id}/annotations", dependencies=guard, status_code=202)
    def put_annotations(document_id: str, body: list[AnnotationIn]):
        store.put_annotations(document_id, [a.model_dump() for a in body])
        return {"ok": True}

    @app.put("/write/learnings/{learning_id}", dependencies=guard, status_code=202)
    def put_learning(learning_id: str, body: LearningIn):
        store.put_learning({"id": learning_id, **body.model_dump()})
        return {"ok": True}

    @app.delete("/write/learnings/{learning_id}", dependencies=guard)
    def delete_learning(learning_id: str):
        store.delete_learning(learning_id)
        return {"ok": True}

    @app.put("/write/threads/{thread_id}", dependencies=guard, status_code=202)
    def put_thread(thread_id: str, body: ThreadIn):
        store.put_thread(thread_id, body.documentId, body.page, body.text)
        return {"ok": True}

    @app.delete("/write/threads/{thread_id}", dependencies=guard)
    def delete_thread(thread_id: str):
        store.delete_thread(thread_id)
        return {"ok": True}

    @app.put("/write/marks/{mark_id}", dependencies=guard)
    def put_mark(mark_id: str, body: MarkIn):
        store.put_mark({"id": mark_id, **body.model_dump()})
        return {"ok": True}

    @app.delete("/write/marks/{mark_id}", dependencies=guard)
    def delete_mark(mark_id: str):
        store.delete_mark(mark_id)
        return {"ok": True}

    @app.put("/write/sections/{section_id}", dependencies=guard, status_code=202)
    def put_section(section_id: str, body: SectionIn):
        try:
            store.put_section({"id": section_id, **body.model_dump()})
        except KeyError as error:
            raise HTTPException(404, "Put the document before its sections.") from error
        return {"ok": True}

    @app.delete("/write/sections/{section_id}", dependencies=guard)
    def delete_section(section_id: str):
        store.delete_section(section_id)
        return {"ok": True}

    @app.get("/write/state", dependencies=guard)
    def state():
        return store.state()

    @app.get("/status", dependencies=read_guard)
    def status():
        return {"model": embedder.name, "reranker": reranker.name if reranker else None, "documents": store.status()}

    @app.post("/search", dependencies=read_guard)
    def search(body: SearchIn):
        scope = Scope(body.courseId, body.workspaceId, body.documentId, body.kinds, body.learningIds, body.markIds, body.fromPage, body.toPage)
        return {"hits": searcher.search(body.query, scope, body.limit, body.mode, body.rerank if reranker else 0, body.minSimilarity)}

    @app.post("/query", dependencies=read_guard)
    def query(body: QueryIn):
        try:
            return reader.query(body.sql, body.params, body.maxRows)
        except QueryError as error:
            raise HTTPException(400, str(error)) from error

    @app.get("/schema", dependencies=read_guard)
    def schema():
        return reader.schema()

    return app
