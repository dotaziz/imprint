# 011 Retrieval service

A local Python service (`retrieval/`) that stores, embeds and searches the learner's materials with Qwen models, and gives Imprint's agents direct read-only access to the store. 010 is the fallback path.

## Rules
### Ownership
1. Deterministic code owns every write to the store. Agents (Claude Code, Codex) read it directly and read-only.
2. The service is a uv project bound to 127.0.0.1; every request carries a bearer token.
3. The store is its own SQLite file (`search.sqlite`) in ignored local storage, rebuildable from Imprint's library. It holds every page as text, but chunks and embeds only reading sections (010 R20).

### Models and chunking
4. Embeddings use `Qwen/Qwen3-Embedding-0.6B` (1024 dimensions). Queries use the instruction format `Instruct: {task}\nQuery:{query}`; documents are embedded without it.
5. The reranker is `Qwen/Qwen3-Reranker-0.6B`. It stays off until the eval shows it beats no reranking.
6. Chunking follows 010 R1-R4, with lengths measured in the embedder's own tokens.

### Writes
7. Only Imprint calls the write API: upsert and delete documents (pages, chapter starts, placement), reading sections (pages already cut at their marks, ordinal), annotations, learnings, threads and marks. Imprint reconciles by the service's state, sending only what changed. The service chunks, embeds and indexes in a background queue with one writer connection.
8. Putting a document's pages drops its sections; Imprint sends them again. A section sent again with the same text keeps its chunks. A model or chunking change drops the sections (Imprint sends them again) and re-embeds the rest once. Status per resource is readable.

### Reads
9. `/search` searches by meaning, keyword or hybrid (reciprocal rank fusion, the default), scoped by area, workspace, resource, kinds, pages, marks and learnings, with optional reranking. Each hit carries its section's id and number.
10. `/query` runs the agent's own SQL on a read-only connection (read-only mode, `query_only`, an authorizer allowing reads only), with `embed(text)`, `embed_document(text)`, `rerank(query, text)`, `vec_distance_cosine` and FTS5 `MATCH`/`bm25`, under row, time and result-size caps.
11. `/schema` describes the tables and columns (including `sections`, `chunk_sections` and how to keep to what the learner has read by joining sections), the model, dimensions, distance metric, instruction format, chunk settings, row counts and example queries, so an agent understands the store before querying it.
12. Agents see everything in the store, including answers to questions not yet asked. Tutor instructions tell them not to reveal those unprompted (010 R17 hides them from the learner).

### Evaluation
13. The eval reports recall@10, MRR@10 and latency for bge-small and Qwen in keyword, meaning, hybrid and hybrid with reranking. It runs on BEIR SciFact through the real store and search; a synthetic page-level set (SciFact has no pages) is not built yet.

### Next stages (not built yet)
14. Imprint starts and stops the service, syncs changes to it, and falls back to 010 when it is down.
15. `search_materials` and `query_store` are agent tools, with tutor instructions.
16. A read-only folder of page files serves the agents' own Read/Grep/Glob.
17. Answer evidence (transcripts and the readable text of handed-in work) is indexed for the agents (001 R44).

## Edge cases
- A section sent before its document is refused (404); Imprint's next reconcile sends both.
- The service is down: Imprint's 010 path serves search, so the tutor keeps working.
- A `/query` that tries to write, attach a database, change a pragma or load an extension is refused.
- A model call inside `/query` (`embed`, `rerank`) is never cut off mid-call; each call checks the time cap and its own count first.

## Done when
- Qwen (with reranking, if kept) beats bge-small on recall@10.
- `/query` refuses every write, attach, pragma change and extension load, and the caps hold.
- Search p95 latency on this machine is under 1 s without reranking and under 3 s when reranking 20.

## Not doing
- Contextual retrieval (model-written context per chunk).
- Pushing passages into grading from the service.
- A multilingual embedder comparison.
