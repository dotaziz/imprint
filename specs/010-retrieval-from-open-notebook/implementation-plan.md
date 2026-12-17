# Plan: 010 Retrieval from Open Notebook

- `server/search-chunker.ts`: `splitText` (recursive splitter), `estimateTokens`, `chunkPages` rebuilt on it with page offsets; `CHUNKING_VERSION`.
- `server/search-embedder.ts`: `meanPool`, `embedText` (chunk + pool), retry helper.
- `server/search-store.ts`: `search_fts` FTS5 table (`porter unicode61 remove_diacritics 2`), triggers keyed by `search_chunks.fts_id`, backfill; `matching()` (BM25 + highlight); shared filter builder; `nearest()` with minimum score and id tie-break; `chunking` column on `search_index`.
- `server/search-service.ts`: `mode` on both schemas; text and vector query paths; links followed in both modes; re-chunk on version change.
- `server/search-ask.ts`: Ask pipeline via `structuredGenerate` on the learning provider; citation check.
- Tests in `tests/search.test.ts`.
