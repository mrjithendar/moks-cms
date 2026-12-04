"""The article index: the shared moks-rag service's `cms_content` collection (Qdrant, bge-m3 dense + BM25 sparse).

Since D-119 this is the only article index. Ask the Blog, the public MCP search, the crews' search tool, the news
desk's "already on the site" check, related articles and internal linking all read it through `MoksRagIndex`, which
implements `app/index.py`'s `Retriever`. The agent's own pgvector index (`seo_article_chunks`) is no longer created,
written or searched.

Who writes it: the web app, never this agent (its moks-rag client refuses every collection but `seo_intel`,
app/moks_rag.py). Publishing, updating or unpublishing a post queues a sync job there (moks-cms src/lib/rag/sync.ts);
`reindex()` below asks the web app to queue posts again, and the Hybrid RAG reindex flow (app/flows/rag_reindex.py)
sends every post and reports on each.

What a search returns:
- `Hit.score` is rag-api's `dense_score`: the cosine of the chunk's bge-m3 vector to the query, comparable across
  queries. Every cutoff that reads `Hit.score` (Ask the Blog's floor) is therefore bge-m3's (app/calibration.py).
- `Hit.fused` is rag-api's rank-fusion score, which orders one answer only. rag-api's order is kept, then this
  service's own steps apply as before: one hit per passage, at most RAG_MAX_PER_ARTICLE per article, and the
  reranker when it is switched on (app/reranker.py).
- `Hit.anchor` is the github-slugger id of the passage's innermost heading, as the site renders it. rag-api stores
  the heading path, not the anchor, so a heading that repeats in one article gets the first one's anchor.

Without RAG_API_URL and RAG_BEARER_TOKEN the index is unavailable: Ask the Blog answers with the fallback and the
flows skip related articles, as they did without pgvector.
"""

from __future__ import annotations

import hashlib
import logging
import re
import time
from typing import Any

from .embeddings import github_slug
from .index import Hit, ranked_hits
from .moks_rag import MAX_TOP_K, RagChunk, RagClient
from .retrieval import Candidate, RetrievalConfig

log = logging.getLogger("seo_agent.rag_index")

PATH_SEP = " › "  # moks-rag app/src/rag_api/chunking.py
NOT_CONFIGURED = "moks-rag is not configured (RAG_API_URL and RAG_BEARER_TOKEN)"
VERSION_TTL_S = 30.0
ARTICLES_TTL_S = 120.0
SIMILAR_QUERY_CHARS = 1500
_HEADING = re.compile(r"^#{1,3}[ \t]+(.+?)[ \t]*#*[ \t]*$", re.M)
_FENCED = re.compile(r"^[ \t]*(```|~~~).*?^[ \t]*\1[ \t]*$", re.M | re.S)


def chunk_to_candidate(c: RagChunk, rank: int) -> Candidate | None:
    """One rag-api source as a retrieval candidate. None for a chunk that does not say which article it is from."""
    m = c.metadata
    path = str(m.get("path") or "").strip()
    article_id = str(m.get("post_id") or "").strip() or c.doc_id
    if not path or not article_id:
        return None
    title = str(m.get("title") or "")
    parts = [p.strip() for p in str(m.get("heading_path") or "").split(PATH_SEP) if p.strip()]
    if parts and parts[0] == title.strip():  # the web app sends "# <title>" first: the title is not a section
        parts = parts[1:]
    anchor = github_slug(parts[-1]) if parts else None
    content = c.text
    key = f"{article_id}:{hashlib.sha256(content.encode()).hexdigest()[:16]}"
    cand = Candidate(key, article_id, title, path, PATH_SEP.join(parts), anchor or None, content, float(c.dense_score or 0.0), str(m.get("category") or ""), vector_rank=rank)
    cand.fused = float(c.score)
    return cand


def similar_query(title: str, body: str) -> str:
    """What an article is about, as one search: its title and h1–h3 headings (code blocks are not headings)."""
    heads = [" ".join(h.split()) for h in _HEADING.findall(_FENCED.sub("", body or ""))]
    return "; ".join(x for x in [" ".join((title or "").split()), *heads] if x)[:SIMILAR_QUERY_CHARS]


class MoksRagIndex:
    def __init__(self, rag: RagClient | None, web: Any = None, config: RetrievalConfig | None = None, reranker: Any = None):
        self.rag = rag
        self.web = web
        cfg = config or RetrievalConfig.from_env()
        # rag-api always fuses dense and sparse: RAG_MODE no longer chooses anything.
        self.config = RetrievalConfig(mode="hybrid", candidates=min(MAX_TOP_K, cfg.candidates), rrf_k=cfg.rrf_k, identifier_boost=cfg.identifier_boost, max_per_article=cfg.max_per_article)
        self.reranker = reranker
        self.available = rag is not None
        self.reason = "" if rag is not None else NOT_CONFIGURED
        self.rebuilding = False
        self.collection = rag.cms_collection if rag is not None else ""
        self._generation = 0
        self._version_cache: tuple[float, str] | None = None
        self._articles_cache: tuple[float, dict[str, dict[str, Any]]] | None = None

    async def search(self, query: str, k: int = 6, *, exclude_article: str | None = None, min_score: float = 0.0, rerank: bool = True) -> list[Hit]:
        """rag-api's hybrid search of cms_content. `min_score` is a cosine floor (rag-api applies it, and it is checked
        again here). `rerank=False` for callers that want the nearest passages by cosine, not the best answers."""
        if self.rag is None or not query.strip():
            return []
        cfg = self.config
        n = min(MAX_TOP_K, max(cfg.candidates, k))
        chunks = await self.rag.query_cms(query, top_k=n, filters={"status": "published"}, min_dense_score=max(0.0, min_score))
        cands: dict[str, Candidate] = {}
        for rank, ch in enumerate(chunks, start=1):
            c = chunk_to_candidate(ch, rank)
            if c is None or c.article_id == exclude_article or c.vector_score < min_score:
                continue
            cands.setdefault(c.key, c)  # rag-api's order: the first of two equal passages is the better ranked
        ordered = list(cands.values())
        if not rerank:
            ordered.sort(key=lambda c: (-c.vector_score, c.key))
        return await ranked_hits(ordered, cfg, k, query, self.reranker if rerank else None)

    async def _articles(self) -> dict[str, dict[str, Any]]:
        now = time.monotonic()
        if self._articles_cache and now - self._articles_cache[0] < ARTICLES_TTL_S:
            return self._articles_cache[1]
        rows = await self.web.published_articles() if self.web is not None else []
        by_id = {str(a.get("id")): a for a in rows if a.get("id")}
        self._articles_cache = (now, by_id)
        return by_id

    async def similar_articles(self, article_id: str, k: int = 8) -> list[tuple[str, str, float]]:
        """Article-level similarity: the article's title and headings searched against every other article, each
        scored by its best passage's cosine. (The pgvector index compared the article's mean chunk vector; rag-api
        gives no vectors, so the article is described by its outline instead.)"""
        if self.rag is None:
            return []
        a = (await self._articles()).get(str(article_id))
        if a is None:
            return []
        query = similar_query(str(a.get("title") or ""), str(a.get("body") or ""))
        if not query:
            return []
        chunks = await self.rag.query_cms(query, top_k=MAX_TOP_K, filters={"status": "published"}, min_dense_score=0.0)
        best: dict[str, tuple[str, str, float]] = {}
        for rank, ch in enumerate(chunks, start=1):
            c = chunk_to_candidate(ch, rank)
            if c is None or c.article_id == str(article_id):
                continue
            if c.article_id not in best or c.vector_score > best[c.article_id][2]:
                best[c.article_id] = (c.article_id, c.path, c.vector_score)
        return sorted(best.values(), key=lambda r: (-r[2], r[1]))[:k]

    async def version(self) -> str:
        """Part of the Ask-the-Blog cache key: changes when a post is added to or removed from the collection, and
        when this process asks for a reindex. rag-api does not say when a stored post's text changed, so an edited
        post's cached answers live until ASK_BLOG_CACHE_TTL_SECONDS at most."""
        if self.rag is None:
            return "none"
        now = time.monotonic()
        if self._version_cache and now - self._version_cache[0] < VERSION_TTL_S:
            return self._version_cache[1]
        try:
            ids = await self.rag.list_documents(self.collection)
            digest = hashlib.sha256("\n".join(sorted(ids)).encode()).hexdigest()[:16]
            v = f"moks-rag:{self.collection}:{len(ids)}:{digest}:{self._generation}"
        except Exception:
            log.warning("could not list the article index's documents", extra={"event": "rag_index_version_failed"})
            if self._version_cache:  # rag-api is briefly away: the answers cached under the last version still stand
                return self._version_cache[1]
            v = f"moks-rag:{self.collection}:unknown:{self._generation}"
        self._version_cache = (now, v)
        return v

    async def overview(self) -> dict[str, Any]:
        """What /admin/article-index shows: where the index is and how many posts it holds. Never the token."""
        out: dict[str, Any] = {"backend": "moks-rag", "available": self.available, "reason": self.reason, "collection": self.collection or None, "url": self.rag.base_url if self.rag else None, "documents": None, "error": None}
        if self.rag is None:
            return out
        try:
            out["documents"] = len(await self.rag.list_documents(self.collection))
        except Exception as e:
            out["error"] = str(e)[:300]
        return out

    async def reindex(self, article_ids: list[str] | None = None, *, full: bool = False, force: bool = False) -> dict[str, int]:
        """Ask the web app to sync posts to cms_content again: the ones named, or every post (published ones are
        sent, the others removed). The web app's background jobs do the work; rag-api embeds only what changed, so
        `full` and `force` change nothing here."""
        if self.web is None:
            raise RuntimeError("the web app is not configured")
        plan = await self.web.rag_posts()
        if not plan.get("configured"):
            raise RuntimeError("Hybrid RAG is off in the web app: no bearer token under Settings → Editorial calendar → Hybrid RAG")
        posts = [p for p in (plan.get("posts") or []) if isinstance(p, dict) and p.get("collection") and p.get("slug")]
        if article_ids:
            self._articles_cache = None
            by_id = await self._articles()
            paths = {str(by_id[i].get("path")) for i in map(str, article_ids) if i in by_id}
            posts = [p for p in posts if f"/{p['collection']}/{p['slug']}" in paths]
        refs = [{"collection": str(p["collection"]), "slug": str(p["slug"])} for p in posts]
        queued = int((await self.web.rag_queue_posts(refs)).get("queued") or 0) if refs else 0
        self._generation += 1
        self._version_cache = None
        self._articles_cache = None
        return {"articles": len(refs), "queued": queued, "to_index": sum(1 for p in posts if p.get("action") == "index"), "to_remove": sum(1 for p in posts if p.get("action") != "index")}
