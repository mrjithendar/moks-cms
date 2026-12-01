"""The article index on moks-rag's cms_content (app/rag_index.py, D-119): what a search returns, article similarity,
the Ask-the-Blog cache version, and reindex through the web app. Stand-in: FakeRag answers the three RagClient calls
MoksRagIndex makes, in rag-api's shapes (moks-rag app/src/rag_api/models.py RetrievedChunk)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import pytest

from app.index import Hit
from app.main import memory_container
from app.moks_rag import RagChunk
from app.rag_index import NOT_CONFIGURED, MoksRagIndex, chunk_to_candidate, similar_query
from app.retrieval import RetrievalConfig
from tests.conftest import ARTICLE, FakeLlm, settings
from tests.test_rag_reindex import RagWeb

OTHER = "22222222-2222-4222-8222-222222222222"
THIRD = "33333333-3333-4333-8333-333333333333"


def chunk(post_id: str, slug: str, title: str, heading_path: str, text: str, dense: float | None, score: float = 0.03) -> RagChunk:
    meta = {"post_id": post_id, "path": f"/blog/{slug}", "title": title, "heading_path": heading_path, "category": "kubernetes", "status": "published"}
    return RagChunk(id=f"{slug}-{abs(hash(text)) % 9999}", doc_id=f"blog:{slug}", score=score, text=text, metadata=meta, dense_score=dense)


@dataclass
class FakeRag:
    chunks: list[RagChunk] = field(default_factory=list)
    doc_ids: list[str] = field(default_factory=lambda: ["blog:ingress-tls", "blog:keda"])
    cms_collection: str = "cms_content"
    base_url: str = "http://rag-api.rag.svc.cluster.local:8000"
    queries: list[dict[str, Any]] = field(default_factory=list)
    lists: int = 0
    fail_list: bool = False

    async def query_cms(self, query: str, *, top_k: int = 5, filters: dict[str, Any] | None = None, min_dense_score: float | None = None) -> list[RagChunk]:
        self.queries.append({"query": query, "top_k": top_k, "filters": filters, "min_dense_score": min_dense_score})
        return [c for c in self.chunks if min_dense_score is None or (c.dense_score or 0.0) >= min_dense_score][:top_k]

    async def list_documents(self, collection: str, *, filters: dict[str, Any] | None = None) -> list[str]:
        self.lists += 1
        if self.fail_list:
            raise RuntimeError("rag-api did not answer")
        return list(self.doc_ids)


CHUNKS = [
    chunk(ARTICLE, "ingress-tls", "Ingress and TLS on Kubernetes", "Ingress and TLS on Kubernetes › Renewal › How it works", "cert-manager renews thirty days before expiry.", 0.71, 0.033),
    chunk(OTHER, "keda", "KEDA autoscaling", "KEDA autoscaling › Scaled objects", "A ScaledObject names the deployment.", 0.64, 0.031),
    chunk(ARTICLE, "ingress-tls", "Ingress and TLS on Kubernetes", "Ingress and TLS on Kubernetes", "An introduction to ingress.", 0.58, 0.030),
    chunk(THIRD, "argo", "Argo CD basics", "Argo CD basics › Sync waves", "Waves order the sync.", 0.41, 0.016),
]


def test_a_source_becomes_a_hit_with_its_section_anchor_and_cosine() -> None:
    c = chunk_to_candidate(CHUNKS[0], 1)
    assert c is not None
    assert (c.article_id, c.path, c.title, c.category) == (ARTICLE, "/blog/ingress-tls", "Ingress and TLS on Kubernetes", "kubernetes")
    assert (c.heading_path, c.anchor) == ("Renewal › How it works", "how-it-works")  # the title is not a section
    assert (c.vector_score, c.fused) == (0.71, 0.033)
    intro = chunk_to_candidate(CHUNKS[2], 3)
    assert intro is not None and (intro.heading_path, intro.anchor) == ("", None)
    # A chunk that does not say which article it is from cannot be cited: left out.
    assert chunk_to_candidate(RagChunk(id="x", doc_id="blog:x", score=0.1, text="t", metadata={"title": "X"}, dense_score=0.9), 1) is None
    # A rag-api that sends no dense_score: cosine 0, so any floor drops it rather than trusting a rank-fusion score.
    old = chunk_to_candidate(chunk(OTHER, "keda", "KEDA", "", "t", None), 1)
    assert old is not None and old.vector_score == 0.0


async def test_search_keeps_rag_apis_order_applies_the_floor_and_asks_for_published_only() -> None:
    rag = FakeRag(chunks=list(CHUNKS))
    idx = MoksRagIndex(rag, config=RetrievalConfig(candidates=20, max_per_article=3))  # type: ignore[arg-type]
    hits = await idx.search("how does renewal work", k=6, min_score=0.5)
    assert [(h.path, h.score) for h in hits] == [("/blog/ingress-tls", 0.71), ("/blog/keda", 0.64), ("/blog/ingress-tls", 0.58)]
    assert hits[0].url == "/blog/ingress-tls#how-it-works" and hits[0].fused == 0.033 and isinstance(hits[0], Hit)
    assert rag.queries == [{"query": "how does renewal work", "top_k": 20, "filters": {"status": "published"}, "min_dense_score": 0.5}]
    assert await idx.search("   ") == [] and len(rag.queries) == 1  # nothing to search for: rag-api is not asked


async def test_search_excludes_an_article_diversifies_and_orders_by_cosine_without_the_reranker() -> None:
    # rag-api ranks by fusion: the best cosine is second here.
    by_fusion = [CHUNKS[1], CHUNKS[0], CHUNKS[2], CHUNKS[3]]
    idx = MoksRagIndex(FakeRag(chunks=by_fusion), config=RetrievalConfig(candidates=20, max_per_article=1))  # type: ignore[arg-type]
    assert [h.path for h in await idx.search("q", k=6)] == ["/blog/keda", "/blog/ingress-tls", "/blog/argo"]  # one per article
    assert [h.path for h in await idx.search("q", k=6, exclude_article=ARTICLE)] == ["/blog/keda", "/blog/argo"]
    assert [h.score for h in await idx.search("q", k=2, rerank=False)] == [0.71, 0.64]  # the news desk's nearest-by-cosine


async def test_the_same_passage_twice_is_one_hit() -> None:
    twice = [CHUNKS[0], chunk(ARTICLE, "ingress-tls", "Ingress and TLS on Kubernetes", "Ingress and TLS on Kubernetes › Renewal › How it works", CHUNKS[0].text, 0.70, 0.02)]
    hits = await MoksRagIndex(FakeRag(chunks=twice)).search("q")  # type: ignore[arg-type]
    assert [h.score for h in hits] == [0.71]


async def test_without_moks_rag_the_index_is_unavailable_and_searches_nothing() -> None:
    idx = MoksRagIndex(None)
    assert (idx.available, idx.reason) == (False, NOT_CONFIGURED)
    assert await idx.search("q") == [] and await idx.similar_articles(ARTICLE) == [] and await idx.version() == "none"
    assert (await idx.overview())["available"] is False


def test_similar_query_is_the_title_and_headings_never_code() -> None:
    body = "Intro.\n\n## Setup\n\n```bash\n# not a heading\nkubectl get pods\n```\n\n### Renewal ###\n\n#### Too deep\n"
    assert similar_query("Ingress  and TLS", body) == "Ingress and TLS; Setup; Renewal"
    assert similar_query("", "") == ""


async def test_similar_articles_scores_every_other_article_by_its_best_passage() -> None:
    rag = FakeRag(chunks=[*CHUNKS, chunk(OTHER, "keda", "KEDA autoscaling", "KEDA autoscaling › Triggers", "Triggers.", 0.69)])
    web = RagWeb()
    idx = MoksRagIndex(rag, web)  # type: ignore[arg-type]
    assert await idx.similar_articles(ARTICLE, k=5) == [(OTHER, "/blog/keda", 0.69), (THIRD, "/blog/argo", 0.41)]
    assert rag.queries[0]["query"] == "Ingress and TLS on Kubernetes; Setup" and rag.queries[0]["top_k"] == 50
    assert await idx.similar_articles("no-such-article") == []


async def test_version_follows_the_stored_posts_and_survives_a_brief_outage() -> None:
    rag = FakeRag()
    idx = MoksRagIndex(rag)  # type: ignore[arg-type]
    v1 = await idx.version()
    assert v1.startswith("moks-rag:cms_content:2:") and await idx.version() == v1 and rag.lists == 1  # cached
    idx._version_cache = (0.0, v1)  # the cache has expired
    rag.doc_ids.append("blog:new-post")
    v2 = await idx.version()
    assert v2 != v1 and v2.startswith("moks-rag:cms_content:3:")
    idx._version_cache = (0.0, v2)
    rag.fail_list = True
    assert await idx.version() == v2  # rag-api away: the last version stands
    assert "unknown" in await MoksRagIndex(FakeRag(fail_list=True)).version()  # type: ignore[arg-type]


async def test_reindex_asks_the_web_app_to_sync_every_post_or_the_ones_named() -> None:
    web = RagWeb()
    idx = MoksRagIndex(FakeRag(), web)  # type: ignore[arg-type]
    before = await idx.version()
    assert await idx.reindex() == {"articles": 5, "queued": 5, "to_index": 3, "to_remove": 2}
    assert len(web.rag_queued) == 5 and await idx.version() != before  # cached answers of the old index are dropped
    web.rag_queued.clear()
    web.rag_rows.append({"collection": "blog", "slug": "ingress-tls", "docId": "blog:ingress-tls", "action": "index"})
    assert await idx.reindex([ARTICLE]) == {"articles": 1, "queued": 1, "to_index": 1, "to_remove": 0}
    assert web.rag_queued == [{"collection": "blog", "slug": "ingress-tls"}]
    with pytest.raises(RuntimeError, match="Hybrid RAG is off"):
        await MoksRagIndex(FakeRag(), RagWeb(rag_configured=False)).reindex()  # type: ignore[arg-type]


async def test_the_service_reindexes_and_reports_the_index_through_moks_rag(llm: FakeLlm) -> None:
    from fastapi.testclient import TestClient

    from app.main import create_app

    web = RagWeb()
    idx = MoksRagIndex(FakeRag(chunks=list(CHUNKS)), web)  # type: ignore[arg-type]
    c = memory_container(settings(), llm=llm, web=web, retriever=idx)
    assert await c.reindex() == {"articles": 5, "queued": 5, "to_index": 3, "to_remove": 2}
    with TestClient(create_app(c)) as client:
        r = client.get("/article-index", headers={"Authorization": f"Bearer {c.settings.agent_token}"})
        assert r.status_code == 200
        assert r.json() == {"backend": "moks-rag", "available": True, "reason": "", "collection": "cms_content", "url": "http://rag-api.rag.svc.cluster.local:8000", "documents": 2, "error": None}
        assert client.get("/chunks", headers={"Authorization": f"Bearer {c.settings.agent_token}"}).status_code == 404
