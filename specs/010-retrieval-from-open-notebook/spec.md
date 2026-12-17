# 010 Retrieval from Open Notebook

How Imprint chunks, embeds and searches what the learner has read, and answers one question from them (Ask). Behaviour is ported from Open Notebook (https://github.com/lfnovo/open-notebook, MIT); the source file is named after each ported rule.

## Rules
### Chunking
1. Text is split by a recursive character splitter with separators `"\n\n"`, `"\n"`, `". "`, `", "`, `" "`, `""` in that order. A separator stays at the start of the piece after it. Pieces merge up to the chunk size with overlap, then are trimmed. (`utils/chunking.py`)
2. Chunk size is 400 tokens, overlap 60 tokens. (`utils/chunking.py`) The TypeScript fallback estimates tokens as characters ÷ 4.
3. Text at or under the chunk size is one chunk. When several chunks result, chunks under 5 tokens are dropped, never all of them. (`utils/chunking.py`)
4. Each chunk keeps the pages it covers. No chunk crosses a reading section or an EPUB chapter start.
5. A change of chunking re-chunks and re-embeds every section once.

### Embedding
6. Embeddings run locally (`bge-small-en-v1.5`, ONNX). Text never goes to a provider for embedding.
7. Text longer than one chunk (learnings, threads, annotations, long queries) is chunked, each chunk embedded, and the vectors mean-pooled: normalise each, average, normalise. (`utils/embedding.py`)
8. Each embedding batch is tried up to 3 times, 2 s apart, before the index is marked failed. (`utils/embedding.py`)

### Search
9. Two modes over the same filters: `text` (keyword) and `vector` (meaning). `/api/search` defaults to `vector`; the retrieval service's `/search` defaults to hybrid (011); the tutor's `search_materials` takes `mode`. (`api/routers/search.py`)
10. Text search uses a full-text index with an English stemmer, lowercase and punctuation split, ranked by BM25, with matched words highlighted. (`migrations/1`, `migrations/29`)
11. Vector search uses cosine similarity and drops results under 0.2. (`domain/notebook.py`)
12. Both modes de-duplicate, then order by score descending and id ascending, then apply the limit. (`migrations/26`)
13. Scope filters (area, workspace, resource, mark or section, learning, tag, days) apply before the limit. A mark scopes to its section's page chunks (a reread's: the page chunks on its pages) and the learner's own chunks on its pages.

### Ask
14. Ask answers one question in three steps: a model plans up to 5 searches (term plus what to extract); each runs a vector search (top 10) and a model writes a partial answer; a model combines the partial answers. (`graphs/ask.py`)
15. Searches with a blank term are dropped; if none remain, Ask fails with a clear error. Empty partial answers are dropped. An empty final answer is an error. (`graphs/ask.py`)
16. Answers cite passages by exact id, and only ids retrieved for this question; any other citation is removed before the answer is returned. (`prompts/ask/*.jinja`)
17. Ask is single-turn and scoped by area, workspace or resource. Learnings and key points the learner has not yet been asked about, or that are due again, never reach the learner through search results or Ask (shown withheld). This hides answers from the learner; the agents that write and grade questions see everything (011).
18. Ask is reached from the search palette.
19. With links on, up to 3 linked learnings add one passage each after the direct hits, with no similarity floor and outside the limit.

### Sections
20. Only what the learner has read is indexed. Each "I got here" that takes them further closes a section: from the previous section's end (or the start) to the mark, cut inside the first and last page. Sections are numbered in reading order per resource ("Section 2 of <title>") and keyed by the mark's id. A section is chunked and embedded when it is marked, re-cut only when its pages or text change, and dropped with its mark. A reread adds no section. Unmarked pages are kept as text, never embedded. Annotations, threads and learnings are indexed wherever they sit; an unchanged one keeps its embedding. Each hit carries its section.

## Edge cases
- A resource with no mark has no page chunks: search finds only the learner's notes, threads and learnings on it.
- Undoing the latest mark drops its section; earlier sections keep their chunks and numbers.
- A note on the page two sections share is shown in the section it overlaps most, the earlier on a tie.
- Indexes from before sections: on start, page chunks outside a section are dropped; marked sections are cut and embedded once.
- A query with no results in either mode returns an empty list, not an error.
- A resource whose embedding failed is still found by text search.
- A citation to a passage outside the retrieved set is removed silently from the answer.
- No passages found for any search: Ask says nothing was found, not an error.

## Done when
- Uploading a book embeds nothing; marking a section embeds only that section; marking the next one does not embed the first again.
- A query for an exact rare word (a name, a formula symbol) finds its passage in text mode even when meaning search ranks it low.
- Chunks prefer paragraph, then line, then sentence breaks.
- Ask never cites a passage it did not retrieve, and never shows words from a learning that is due.
- Existing search behaviour and tests keep passing.

## Not doing
- Provider embeddings or provider batch size 50 (Imprint embeds locally, one passage per call).
- Markdown or HTML header splitting (resources arrive as pages; EPUB is already split by chapter).
- Embedding pages ahead of the learner's marks.
- Title search (the palette already finds resources by title).
