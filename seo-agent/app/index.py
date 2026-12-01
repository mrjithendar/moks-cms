"""What every article retriever returns and promises (`Hit`, `Retriever`), the last step every search shares
(`ranked_hits`: diversify, then the reranker when it is on) and an in-memory retriever for tests.

The article index itself is the shared moks-rag service's `cms_content` collection (app/rag_index.py, D-119). Until
D-119 this module also held `PgVectorIndex`, the agent's own pgvector table `seo_article_chunks`; that table is no
longer created, written or searched (docs/seo/RAG.md "Removing the old table").
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from . import metrics
from .retrieval import Candidate, RetrievalConfig, diversify


@dataclass
class Hit:
    article_id: str
    title: str
    path: str
    heading_path: str
    anchor: str | None
    content: str
    score: float  # cosine similarity of the chunk, in every mode
    category: str = ""
    fused: float = 0.0  # hybrid ranking score (RRF + identifier boost); = score in vector mode
    ranks: dict[str, Any] | None = None  # {"vector": r, "text": r, "ids": n}: why it ranked (eval, debugging)

    @property
    def url(self) -> str:
        return f"{self.path}#{self.anchor}" if self.anchor else self.path


class Retriever(Protocol):
    available: bool

    async def search(self, query: str, k: int = 6, *, exclude_article: str | None = None, min_score: float = 0.0, rerank: bool = True) -> list[Hit]: ...
    async def similar_articles(self, article_id: str, k: int = 8) -> list[tuple[str, str, float]]: ...
    async def version(self) -> str: ...


def to_hit(c: Candidate) -> Hit:
    return Hit(c.article_id, c.title, c.path, c.heading_path, c.anchor, c.content, round(c.vector_score, 6), c.category, round(c.fused, 6), {"vector": c.vector_rank, "text": c.text_rank, "ids": c.id_matches})


async def ranked_hits(fused: list[Candidate], cfg: RetrievalConfig, k: int, query: str, reranker: Any = None) -> list[Hit]:
    """The final top k: the fused order, diversified, or with the reranker switched on its order for the first
    `reranker.window(N)` of the diversified top N and the fused order after them. Shared by MoksRagIndex and the eval's
    LocalIndex, so the evaluation measures what production runs. Whatever the reranker's outcome, the hits are the
    ones the fused order would give from the same pool (it reorders, it never adds or drops a passage)."""
    if reranker is None or not reranker.enabled:
        return [to_hit(x) for x in diversify(fused, k, cfg.max_per_article)]
    pool = [to_hit(x) for x in diversify(fused, max(cfg.candidates, k), cfg.max_per_article)]
    n = reranker.window(cfg.candidates)
    head, outcome = await reranker.rerank(query, pool[:n])
    metrics.RAG_RERANK.labels(outcome).inc()
    return (head + pool[n:])[:k]


class MemoryRetriever:
    """In-memory retriever over fixture hits (graph unit tests)."""

    def __init__(self, hits: list[Hit] | None = None, available: bool = True):
        self.hits = hits or []
        self.available = available
        self.queries: list[str] = []

    async def search(self, query: str, k: int = 6, *, exclude_article: str | None = None, min_score: float = 0.0, rerank: bool = True) -> list[Hit]:
        self.queries.append(query)
        words = {w for w in query.lower().split() if len(w) > 2}
        scored = []
        for h in self.hits:
            if h.article_id == exclude_article:
                continue
            text = f"{h.title} {h.heading_path} {h.content}".lower()
            s = sum(1 for w in words if w in text) / max(1, len(words))
            scored.append(Hit(**{**h.__dict__, "score": s}))
        return sorted(scored, key=lambda h: -h.score)[:k]

    async def similar_articles(self, article_id: str, k: int = 8) -> list[tuple[str, str, float]]:
        seen: dict[str, tuple[str, str, float]] = {}
        for h in self.hits:
            if h.article_id != article_id and h.article_id not in seen:
                seen[h.article_id] = (h.article_id, h.path, h.score)
        return list(seen.values())[:k]

    async def version(self) -> str:
        return f"mem:{len(self.hits)}"
