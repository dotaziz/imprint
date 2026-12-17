import argparse
import os
import sys

import uvicorn

from .app import create_app
from .models import EMBEDDERS, Reranker, limit_threads


def main() -> None:
    parser = argparse.ArgumentParser(prog="imprint_retrieval")
    parser.add_argument("--db", required=True)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--embedder", choices=sorted(EMBEDDERS), default="qwen")
    parser.add_argument("--no-reranker", action="store_true")
    args = parser.parse_args()
    write_token, read_token = os.environ.get("IMPRINT_RETRIEVAL_WRITE_TOKEN"), os.environ.get("IMPRINT_RETRIEVAL_READ_TOKEN")
    if not write_token or not read_token or write_token == read_token:
        sys.exit("IMPRINT_RETRIEVAL_WRITE_TOKEN and IMPRINT_RETRIEVAL_READ_TOKEN are required and must differ.")
    limit_threads()
    app = create_app(args.db, EMBEDDERS[args.embedder], None if args.no_reranker else Reranker(), write_token, read_token)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


main()
