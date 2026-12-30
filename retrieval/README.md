# imprint-retrieval

Imprint's search store and models. Imprint's server is the only writer; Claude Code and Codex read the store directly through `/search`, `/query` (read-only SQL with `embed()` and `rerank()`) and `/schema`. See `specs/011-retrieval-service/spec.md`.

Imprint starts it itself (`server/retrieval-service.ts`) with fresh write and read tokens and keeps the store in `.local/retrieval/search-<embedder>.sqlite`. Settings, read at server start:

| Variable | Default | |
|---|---|---|
| `IMPRINT_RETRIEVAL` | on | `off` uses only the in-process index |
| `IMPRINT_RETRIEVAL_EMBEDDER` | `bge-small` | or `qwen` |
| `IMPRINT_RETRIEVAL_RERANKER` | off | `on` loads Qwen3-Reranker |

The desktop app does not include this project, because it needs over 1 GB; there the in-process index does all searching. To use the service with it, set `IMPRINT_RETRIEVAL_PATH` to this folder.

When the service is down, search falls back to the in-process index and `query_store` reports it unavailable.

```
uv run pytest
uv run python eval/run.py --queries 100 --corpus 1000
```
