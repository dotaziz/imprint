# Tasks: 011

## Stage 1
- [x] T1 uv project `retrieval/`, CPU torch, deps
- [x] T2 models: Qwen embed (query/document), Qwen rerank, bge-small
- [x] T3 store: schema, single writer, chunking, FTS5, sqlite-vec, per-resource index fingerprint
- [x] T4 read-only SQL with embed/embed_document/rerank, function allowlist, value/row/time/model-call caps; `/query`, `/schema`
- [x] T5 `/search` (vector, text, hybrid RRF, rerank, page bounds, mark ids)
- [x] T6 write API, `/write/state`, background embedding, status; separate write and read tokens
- [ ] T7 eval numbers on this machine (SciFact subset running; synthetic page-level set still to do)
- [x] T8 pytest
## Stage 2
- [x] T9 Imprint starts the service (IMPRINT_RETRIEVAL, IMPRINT_RETRIEVAL_EMBEDDER, IMPRINT_RETRIEVAL_RERANKER); SearchService mirrors the library; falls back to the in-process index
- [x] T10 `search_materials` through the service (hybrid default); `describe_store` + `query_store` for Claude and Codex
- [ ] T11 pick the embedder and reranker from T7; set the default
## Stage 4
- [ ] T12 read-only page files for the agents' own Read/Grep/Glob
