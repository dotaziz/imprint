"""Retrieval eval: BEIR SciFact through the real store and search. Reports recall@10, MRR@10 and latency per configuration.

uv run python eval/run.py [--queries 100] [--configs bge-small:vector,qwen:hybrid+rerank20]
"""

import argparse
import csv
import json
import random
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from huggingface_hub import hf_hub_download  # noqa: E402

from imprint_retrieval.models import EMBEDDERS, Reranker, limit_threads  # noqa: E402
from imprint_retrieval.search import Scope, Searcher  # noqa: E402
from imprint_retrieval.store import Store  # noqa: E402

CACHE = Path(__file__).resolve().parent.parent / ".eval"
DEFAULT_CONFIGS = "bge-small:text,bge-small:vector,bge-small:hybrid,qwen:vector,qwen:hybrid,qwen:hybrid+rerank20"


def load_scifact():
    import pyarrow.parquet as pq

    corpus_path = hf_hub_download("BeIR/scifact", "corpus/corpus-00000-of-00001.parquet", repo_type="dataset")
    queries_path = hf_hub_download("BeIR/scifact", "queries/queries-00000-of-00001.parquet", repo_type="dataset")
    qrels_path = hf_hub_download("BeIR/scifact-qrels", "test.tsv", repo_type="dataset")
    corpus = {str(d["_id"]): (d["title"], d["text"]) for d in pq.read_table(corpus_path).to_pylist()}
    queries = {str(q["_id"]): q["text"] for q in pq.read_table(queries_path).to_pylist()}
    relevant: dict[str, set[str]] = {}
    with open(qrels_path) as f:
        for row in csv.DictReader(f, delimiter="\t"):
            if int(row["score"]) > 0:
                relevant.setdefault(row["query-id"], set()).add(row["corpus-id"])
    return corpus, {q: queries[q] for q in relevant}, relevant


def build(embedder_name: str, corpus: dict) -> str:
    """One store per embedder and corpus size, built once and reused: every abstract is a one-page resource, read whole (one section)."""
    CACHE.mkdir(exist_ok=True)
    path = CACHE / f"scifact-{embedder_name}-{len(corpus)}.sqlite"
    store = Store(str(path), EMBEDDERS[embedder_name], batch=32)
    have = {r[0] for r in store.db.execute("SELECT id FROM sections")}
    missing = [d for d in corpus if d not in have]
    for doc_id in missing:
        title, text = corpus[doc_id]
        page = f"{title}\n\n{text}"
        store.put_document(doc_id, title, [(1, page)])
        store.put_section({"id": doc_id, "documentId": doc_id, "ordinal": 1, "fromPage": 1, "toPage": 1, "pages": [{"page": 1, "text": page}]})
    started = time.monotonic()
    pending = store.db.execute("SELECT count(*) FROM chunks WHERE embedding IS NULL").fetchone()[0]
    if pending:
        print(f"  embedding {pending} chunks with {embedder_name}…", flush=True)
        store.settle()
        print(f"  {pending} chunks in {time.monotonic() - started:.0f} s ({pending / (time.monotonic() - started):.1f}/s)", flush=True)
    store.close()
    return str(path)


def evaluate(searcher: Searcher, mode: str, rerank: int, queries: dict, relevant: dict, k: int = 10) -> dict:
    recalls, reciprocal, seconds = [], [], []
    for qid, text in queries.items():
        started = time.monotonic()
        hits = searcher.search(text, Scope(), limit=k, mode=mode, rerank=rerank)
        seconds.append(time.monotonic() - started)
        ranked = list(dict.fromkeys(h["document_id"] for h in hits))[:k]
        wanted = relevant[qid]
        recalls.append(len(wanted & set(ranked)) / len(wanted))
        reciprocal.append(next((1 / (i + 1) for i, d in enumerate(ranked) if d in wanted), 0.0))
    seconds.sort()
    return {"recall@10": statistics.mean(recalls), "mrr@10": statistics.mean(reciprocal),
            "p50_s": seconds[len(seconds) // 2], "p95_s": seconds[int(len(seconds) * 0.95) - 1]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--queries", type=int, default=100)
    parser.add_argument("--configs", default=DEFAULT_CONFIGS)
    parser.add_argument("--corpus", type=int, default=0, help="abstracts to index: every relevant one plus random others up to this many (0 = all)")
    args = parser.parse_args()
    limit_threads()
    corpus, queries, relevant = load_scifact()
    picked = dict(sorted(random.Random(7).sample(sorted(queries.items()), min(args.queries, len(queries)))))
    if args.corpus:
        needed = set().union(*(relevant[q] for q in picked)) & corpus.keys()
        others = random.Random(7).sample(sorted(corpus.keys() - needed), max(0, args.corpus - len(needed)))
        corpus = {d: corpus[d] for d in sorted(needed | set(others))}
    print(f"SciFact: {len(corpus)} abstracts, {len(picked)} of {len(queries)} test questions", flush=True)
    reranker = None
    results = []
    for config in args.configs.split(","):
        embedder_name, how = config.split(":")
        mode, _, rerank_part = how.partition("+rerank")
        rerank = int(rerank_part or 0)
        path = build(embedder_name, corpus)
        if rerank and reranker is None:
            reranker = Reranker()
        searcher = Searcher(path, EMBEDDERS[embedder_name], reranker if rerank else None)
        scores = evaluate(searcher, mode, rerank, picked, relevant)
        results.append((config, scores))
        print(f"{config:28} recall@10 {scores['recall@10']:.3f}  mrr@10 {scores['mrr@10']:.3f}  p50 {scores['p50_s']:.2f}s  p95 {scores['p95_s']:.2f}s", flush=True)
    (CACHE / "results.json").write_text(json.dumps({c: s for c, s in results}, indent=2))


if __name__ == "__main__":
    main()
