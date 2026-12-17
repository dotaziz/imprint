"""Embedding and reranking models. Qwen3 is the default; bge-small is the baseline Imprint used before."""

import os
from dataclasses import dataclass
from functools import cached_property

import numpy as np

QUERY_TASK = "Given a learner's question, retrieve passages from their study materials that answer it"


@dataclass
class Embedder:
    name: str
    dims: int
    query_prompt: str

    @cached_property
    def model(self):
        import torch
        from sentence_transformers import SentenceTransformer

        return SentenceTransformer(self.name, device="cpu", model_kwargs={"dtype": torch.float32})

    @property
    def tokenizer(self):
        return self.model.tokenizer

    def count_tokens(self, text: str) -> int:
        return len(self.tokenizer.encode(text, add_special_tokens=False))

    def embed_queries(self, texts: list[str]) -> np.ndarray:
        return self.model.encode(texts, prompt=self.query_prompt, normalize_embeddings=True, convert_to_numpy=True).astype(np.float32)

    def embed_documents(self, texts: list[str], batch_size: int = 8) -> np.ndarray:
        return self.model.encode(texts, batch_size=batch_size, normalize_embeddings=True, convert_to_numpy=True).astype(np.float32)


QWEN = Embedder("Qwen/Qwen3-Embedding-0.6B", 1024, f"Instruct: {QUERY_TASK}\nQuery:")
BGE_SMALL = Embedder("BAAI/bge-small-en-v1.5", 384, "Represent this sentence for searching relevant passages: ")
EMBEDDERS = {"qwen": QWEN, "bge-small": BGE_SMALL}


class Reranker:
    """Qwen3-Reranker scores a (query, passage) pair by the model's yes/no judgement, as its model card describes."""

    name = "Qwen/Qwen3-Reranker-0.6B"
    max_length = 4096
    prefix = '<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the Instruct provided. Note that the answer can only be "yes" or "no".<|im_end|>\n<|im_start|>user\n'
    suffix = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"

    @cached_property
    def _loaded(self):
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        tokenizer = AutoTokenizer.from_pretrained(self.name, padding_side="left")
        model = AutoModelForCausalLM.from_pretrained(self.name, dtype=torch.float32).eval()
        return tokenizer, model, tokenizer.convert_tokens_to_ids("yes"), tokenizer.convert_tokens_to_ids("no")

    def score(self, query: str, passages: list[str], batch_size: int = 4) -> list[float]:
        import torch

        tokenizer, model, yes, no = self._loaded
        prefix = tokenizer.encode(self.prefix, add_special_tokens=False)
        suffix = tokenizer.encode(self.suffix, add_special_tokens=False)
        scores: list[float] = []
        for start in range(0, len(passages), batch_size):
            pairs = [f"<Instruct>: {QUERY_TASK}\n<Query>: {query}\n<Document>: {passage}" for passage in passages[start : start + batch_size]]
            encoded = tokenizer(pairs, padding=False, truncation="longest_first", return_attention_mask=False, max_length=self.max_length - len(prefix) - len(suffix))
            encoded["input_ids"] = [prefix + ids + suffix for ids in encoded["input_ids"]]
            batch = tokenizer.pad(encoded, padding=True, return_tensors="pt")
            with torch.no_grad():
                logits = model(**batch, logits_to_keep=1, use_cache=False).logits[:, -1, :]
            pair = torch.stack([logits[:, no], logits[:, yes]], dim=1)
            scores.extend(torch.nn.functional.log_softmax(pair, dim=1)[:, 1].exp().tolist())
        return scores


def limit_threads() -> None:
    """Leave cores for Imprint and the tutor CLI running beside the service."""
    import torch

    torch.set_num_threads(int(os.environ.get("IMPRINT_RETRIEVAL_THREADS", max(1, (os.cpu_count() or 2) // 2))))
