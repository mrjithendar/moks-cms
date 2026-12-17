"""Client for the shared moks-rag service (mrjithendar/moks-rag, namespace rag): hybrid retrieval over Qdrant.

The agent owns one collection, `seo_intel` (RAG_SEO_COLLECTION: keyword clusters, Search Console performance,
competitor briefs, brand and style guidelines; app/seo_intel.py), and reads the web app's articles from `cms_content`
(RAG_CMS_COLLECTION) for internal links, the cannibalization check and grounding (app/site_context.py). Off unless
RAG_API_URL and RAG_BEARER_TOKEN are both set (Settings.rag_enabled).

The contract (moks-rag/app/src/rag_api/main.py and models.py):
- POST /ingest {collection, doc_id, text, title, source, metadata} → {doc_id, collection, chunks_ingested}. rag-api
  deletes a doc_id's chunks before it upserts the new ones, so ingesting the same doc_id again replaces it, and a
  retried ingest cannot duplicate anything. This client always sends a doc_id for that reason.
- DELETE /documents/{doc_id}?collection=… → {deleted}. rag-api's default collection is "all" (every service's
  collections): this client always names one. rag-api has no GET for a document.
- POST /query {collection, query, top_k, filters, include_answer} → {sources: [{id, doc_id, score, text, metadata}]}.
  `include_answer` is always false here: rag-api's answer is a model call through rag-api's own LiteLLM key, not the
  agent's. The agent's crews write with the agent's own LiteLLM key (app/llm_gateway.py).
  `score` is a Reciprocal Rank Fusion score: it orders one answer's sources and says nothing about how similar a
  passage is, so nothing here compares it with a fixed number.
- Every request: Authorization: Bearer <RAG_BEARER_TOKEN>, X-Service-Name: moks-seo-agent, and an X-Request-ID that
  stays the same across retries (rag-api logs it with each request).

The bearer token is shared by every caller of rag-api and opens every collection; X-Service-Name only labels rag-api's
logs. So this client refuses, before sending anything, a write (ingest, delete) to any collection but the agent's own,
and a query of any collection but the two it is configured with (and the repo index, read-only, when
RAG_REPOS_COLLECTION names it: topic validation, D-162).

Retries: connection errors, timeouts, 408/425/429 and 5xx, with exponential backoff (a Retry-After of up to 30 s
replaces the backoff). Anything else (401, 404, 422) raises at once. One JSON log line per request, after its
retries, that says what happened ("moks-rag ingest seo_intel keyword_cluster:x: 2 chunks, 0.5 s"): operation,
collection, doc_id, status, attempts, duration and request id, never the token, the text or the query.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx

from . import metrics, tracing
from .runs import CURRENT_RUN_ID

log = logging.getLogger("seo_agent.moks_rag")

SERVICE_NAME = "moks-seo-agent"
TRANSIENT_STATUS = frozenset({408, 425, 429, 500, 502, 503, 504})
MAX_RETRY_AFTER_S = 30.0
MAX_TEXT_CHARS = 400_000  # one document; rag-api chunks it (1,500 characters each by default)
MAX_QUERY_CHARS = 4000
MAX_TOP_K = 50  # rag-api's own limit
# KAN-238: the claim verifier's bounds (moks-rag verification/contract.py: 60,000 characters, 25 claims, 120 s).
CLAIM_TEXT_MAX = 60_000
CLAIM_MAX = 25
CLAIM_DEADLINE_S = 60.0
CLAIM_DEADLINE_MAX_S = 120.0
DOC_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9:_.\-]{0,299}")


class RagError(Exception):
    """A request that did not succeed. `status` 0 = no HTTP answer (connection error, timeout)."""

    def __init__(self, status: int, message: str, *, op: str = "", request_id: str = ""):
        super().__init__(f"moks-rag {op or 'request'} failed: {status or 'no answer'} {message}".strip())
        self.status = status
        self.message = message
        self.op = op
        self.request_id = request_id

    @property
    def transient(self) -> bool:
        return self.status == 0 or self.status in TRANSIENT_STATUS


class RagWriteRefused(RagError):
    """A write to (or a query of) a collection this agent may not touch. Never sent."""

    def __init__(self, op: str, collection: str, allowed: tuple[str, ...]):
        super().__init__(0, f"collection {collection!r} is not one of {', '.join(allowed)}", op=op)
        self.collection = collection

    @property
    def transient(self) -> bool:
        return False


@dataclass(frozen=True)
class RagChunk:
    """One retrieved chunk. `metadata` is the Qdrant payload rag-api stored with it, without the text."""

    id: str
    doc_id: str
    score: float
    text: str
    metadata: dict[str, Any] = field(default_factory=dict)
    # Cosine similarity of the chunk's dense vector to the query (rag-api 0.2.0): comparable across queries, unlike
    # `score`. None from a rag-api that does not send it.
    dense_score: float | None = None


@dataclass
class RagClient:
    base_url: str
    token: str
    seo_collection: str = "seo_intel"
    cms_collection: str = "cms_content"
    repos_collection: str = ""  # the repo index (RAG_REPOS_COLLECTION); "" = never queried
    timeout_s: float = 120.0
    query_timeout_s: float = 20.0
    attempts: int = 3
    backoff_s: float = 1.0
    transport: httpx.AsyncBaseTransport | None = None
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep
    _client: httpx.AsyncClient | None = field(default=None, init=False, repr=False)

    def __post_init__(self) -> None:
        if not self.base_url or not self.token:
            raise ValueError("RagClient needs RAG_API_URL and RAG_BEARER_TOKEN")
        self.attempts = max(1, self.attempts)

    @classmethod
    def from_settings(cls, settings: Any, **kw: Any) -> RagClient | None:
        """The client for these settings, or None when moks-rag is not configured."""
        if not getattr(settings, "rag_enabled", False):
            return None
        return cls(
            settings.rag_api_url,
            settings.rag_bearer_token,
            seo_collection=settings.rag_seo_collection,
            cms_collection=settings.rag_cms_collection,
            repos_collection=getattr(settings, "rag_repos_collection", ""),
            timeout_s=settings.rag_timeout_s,
            query_timeout_s=settings.rag_query_timeout_s,
            **kw,
        )

    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=self.base_url.rstrip("/"),
                headers={"Authorization": f"Bearer {self.token}", "X-Service-Name": SERVICE_NAME, "User-Agent": f"{SERVICE_NAME}/1"},
                timeout=httpx.Timeout(self.timeout_s, connect=5.0),
                transport=self.transport,
                follow_redirects=False,  # the token must never follow a redirect to another host
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    # --- operations ------------------------------------------------------------------------------------------------

    async def ingest(self, *, doc_id: str, text: str, title: str | None = None, source: str | None = None, metadata: dict[str, Any] | None = None, collection: str | None = None) -> dict[str, Any]:
        """Index one document in the agent's own collection, replacing an earlier version with the same doc_id."""
        target = collection or self.seo_collection
        self._writable("ingest", target)
        if not DOC_ID.fullmatch(doc_id):
            raise ValueError("doc_id is required: letters, digits and : _ . - only, at most 300 (a repeated ingest replaces it; DELETE cannot route a '/')")
        if not text.strip():
            raise ValueError("text is empty")
        body: dict[str, Any] = {"collection": target, "doc_id": doc_id, "text": text[:MAX_TEXT_CHARS], "metadata": dict(metadata or {})}
        if title:
            body["title"] = title[:300]
        if source:
            body["source"] = source[:500]
        return await self._request("ingest", "POST", "/ingest", collection=target, doc_id=doc_id, json=body)

    async def delete_document(self, doc_id: str, *, collection: str | None = None) -> dict[str, Any]:
        """Remove one document's chunks from the agent's own collection (never from "all")."""
        target = collection or self.seo_collection
        self._writable("delete", target)
        if not DOC_ID.fullmatch(doc_id):
            raise ValueError("doc_id is required: letters, digits and : _ . - only, at most 300")
        return await self._request("delete", "DELETE", f"/documents/{_quote(doc_id)}", collection=target, doc_id=doc_id, params={"collection": target})

    async def query(self, collection: str, query: str, *, top_k: int = 5, filters: dict[str, str | int | float | bool] | None = None, min_dense_score: float | None = None) -> list[RagChunk]:
        """Hybrid (dense + sparse, RRF) search of one collection. Sources only: rag-api's own answer is never asked for.
        `min_dense_score` is rag-api's cosine floor for this search; None leaves it to rag-api (its default, or its
        min_dense_score model when one is active)."""
        readable = tuple(c for c in (self.seo_collection, self.cms_collection, self.repos_collection) if c)
        if collection not in readable:
            raise RagWriteRefused("query", collection, readable)
        q = " ".join(query.split())[:MAX_QUERY_CHARS]
        if not q:
            return []
        body: dict[str, Any] = {"collection": collection, "query": q, "top_k": max(1, min(MAX_TOP_K, int(top_k))), "include_answer": False}
        if filters:
            body["filters"] = filters
        if min_dense_score is not None:
            body["min_dense_score"] = max(-1.0, min(1.0, float(min_dense_score)))
        data = await self._request("query", "POST", "/query", collection=collection, json=body, wait_s=self.query_timeout_s)
        return [_chunk(s) for s in (data.get("sources") or []) if isinstance(s, dict)]

    async def query_seo(self, query: str, *, top_k: int = 5, filters: dict[str, str | int | float | bool] | None = None) -> list[RagChunk]:
        return await self.query(self.seo_collection, query, top_k=top_k, filters=filters)

    async def query_repos(self, query: str, *, top_k: int = 5) -> list[RagChunk]:
        """The author's repositories' documents (D-162). Refused when RAG_REPOS_COLLECTION is not set."""
        if not self.repos_collection:
            raise RagWriteRefused("query", "(repos)", (self.seo_collection, self.cms_collection))
        return await self.query(self.repos_collection, query, top_k=top_k)

    async def query_cms(self, query: str, *, top_k: int = 5, filters: dict[str, str | int | float | bool] | None = None, min_dense_score: float | None = None) -> list[RagChunk]:
        return await self.query(self.cms_collection, query, top_k=top_k, filters=filters, min_dense_score=min_dense_score)

    async def list_documents(self, collection: str, *, filters: dict[str, str | int | float | bool] | None = None) -> list[str]:
        """Every doc_id a collection holds (POST /documents/list), or those whose metadata matches every filter."""
        if collection not in (self.seo_collection, self.cms_collection):
            raise RagWriteRefused("list", collection, (self.seo_collection, self.cms_collection))
        body: dict[str, Any] = {"collection": collection}
        if filters:
            body["filters"] = filters
        data = await self._request("list", "POST", "/documents/list", collection=collection, json=body, wait_s=self.query_timeout_s)
        return [str(d) for d in (data.get("doc_ids") or []) if isinstance(d, str)]

    async def verify_claims(self, *, draft_id: str, revision: str, text: str, deadline_s: float = CLAIM_DEADLINE_S, max_claims: int | None = None) -> dict[str, Any]:
        """KAN-238: moks-rag's claim verifier (KAN-235 contract v1, POST /internal/v1/claims/verify) on one exact draft
        revision of an article in cms_content's knowledge. Sent once, never retried: the verifier spends LiteLLM tokens,
        and a timeout or an outage is reported to the editor as such (a dependency error is never an evidence gap).
        Needs the "verify" access rule for this service in rag-api's policy."""
        body: dict[str, Any] = {"draft_id": draft_id, "revision": revision, "collection": self.cms_collection, "text": text[:CLAIM_TEXT_MAX], "deadline_seconds": max(1.0, min(CLAIM_DEADLINE_MAX_S, float(deadline_s)))}
        if max_claims is not None:
            body["max_claims"] = max(1, min(CLAIM_MAX, int(max_claims)))
        return await self._request("verify", "POST", "/internal/v1/claims/verify", collection=self.cms_collection, doc_id=draft_id, json=body, wait_s=body["deadline_seconds"] + 15.0, attempts=1)

    # --- transport -------------------------------------------------------------------------------------------------

    def _writable(self, op: str, collection: str) -> None:
        if collection != self.seo_collection:
            metrics.MOKS_RAG_REQUESTS.labels(op=op, outcome="refused").inc()
            log.warning("moks-rag write refused", extra={"event": "moks_rag_refused", "op": op, "collection": collection})
            raise RagWriteRefused(op, collection, (self.seo_collection,))

    async def _request(self, op: str, method: str, path: str, *, collection: str, doc_id: str | None = None, json: Any = None, params: dict[str, str] | None = None, wait_s: float | None = None, attempts: int | None = None) -> dict[str, Any]:
        tries = max(1, attempts) if attempts is not None else self.attempts
        request_id = uuid.uuid4().hex
        started = time.monotonic()
        status = 0
        data: Any = {}
        error: RagError | None = None
        attempt = 0
        with tracing.span(f"moks_rag.{op}", {"collection": collection, "request_id": request_id}):
            for attempt in range(1, tries + 1):
                wait: float | None = None
                try:
                    headers = tracing.inject({"X-Request-ID": request_id})
                    kw: dict[str, Any] = {"headers": headers, "json": json, "params": params}
                    if wait_s is not None:
                        kw["timeout"] = httpx.Timeout(wait_s, connect=5.0)
                    r = await self.client.request(method, path, **kw)
                    status = r.status_code
                    if status < 400:
                        data = r.json() if r.content else {}
                        error = None
                        break
                    error = RagError(status, _detail(r), op=op, request_id=request_id)
                    wait = _retry_after(r)
                except httpx.HTTPError as e:  # connection refused, DNS, timeouts, protocol errors
                    status = 0
                    error = RagError(0, type(e).__name__, op=op, request_id=request_id)
                except ValueError:  # a 2xx whose body is not JSON
                    error = RagError(status, "the answer is not JSON", op=op, request_id=request_id)
                    break
                if not error.transient or attempt == tries:
                    break
                delay = wait if wait is not None else self.backoff_s * (2 ** (attempt - 1))
                log.warning(
                    f"moks-rag {_what(op, collection, doc_id)}: {_answer(status, error.message)}, retrying in {delay:.1f} s (attempt {attempt} of {tries})",
                    extra={"event": "moks_rag_retry", "op": op, "collection": collection, "status": status, "attempt": attempt, "delay_s": round(delay, 2), "request_id": request_id},
                )
                await self.sleep(delay)
        seconds = time.monotonic() - started
        metrics.MOKS_RAG_SECONDS.labels(op=op).observe(seconds)
        metrics.MOKS_RAG_REQUESTS.labels(op=op, outcome="error" if error else "ok").inc()
        fields = {"event": "moks_rag_request", "op": op, "collection": collection, "status": status, "attempts": attempt, "duration_ms": round(seconds * 1000, 1), "request_id": request_id, "run_id": CURRENT_RUN_ID.get()}
        if doc_id:
            fields["doc_id"] = doc_id[:300]
        if error is not None:
            log.warning(f"moks-rag {_what(op, collection, doc_id)} failed after {_attempts(attempt)}: {_answer(status, error.message[:300])}", extra={**fields, "error": error.message[:300]})
            raise error
        result = f"HTTP {status}"
        if op == "ingest":
            fields["chunks"] = data.get("chunks_ingested")
            result = f"{fields['chunks']} chunk{'' if fields['chunks'] == 1 else 's'}"
        elif op == "query":
            fields["hits"] = len(data.get("sources") or [])
            result = f"{fields['hits']} hit{'' if fields['hits'] == 1 else 's'}"
        elif op == "delete":
            result = "deleted"
        elif op == "verify":
            fields["claims"] = len(data.get("claims") or [])
            result = f"{fields['claims']} claim{'' if fields['claims'] == 1 else 's'}" + (" (partial)" if data.get("partial") else "")
        log.info(f"moks-rag {_what(op, collection, doc_id)}: {result}, {seconds:.1f} s" + (f" ({_attempts(attempt)})" if attempt > 1 else ""), extra=fields)
        return data if isinstance(data, dict) else {}


def _what(op: str, collection: str, doc_id: str | None) -> str:
    """What a request did, for its log line: `ingest seo_intel keyword_cluster:x` (never the text or the query)."""
    return f"{op} {collection}" + (f" {doc_id[:300]}" if doc_id else "")


def _answer(status: int, message: str) -> str:
    return f"{status or 'no answer'}" + (f" {message}" if message else "")


def _attempts(n: int) -> str:
    return f"{n} attempt{'' if n == 1 else 's'}"


def _quote(doc_id: str) -> str:
    from urllib.parse import quote

    return quote(doc_id, safe="")


def _chunk(s: dict[str, Any]) -> RagChunk:
    meta = s.get("metadata")
    try:
        score = float(s.get("score") or 0.0)
    except (TypeError, ValueError):
        score = 0.0
    try:
        dense = None if s.get("dense_score") is None else float(s["dense_score"])
    except (TypeError, ValueError):
        dense = None
    return RagChunk(id=str(s.get("id") or ""), doc_id=str(s.get("doc_id") or ""), score=score, text=str(s.get("text") or ""), metadata=dict(meta) if isinstance(meta, dict) else {}, dense_score=dense)


def _detail(r: httpx.Response) -> str:
    """FastAPI's {"detail": ...}, shortened; never the request (it holds the token in its headers)."""
    try:
        j = r.json()
    except ValueError:
        return r.reason_phrase or ""
    d = j.get("detail") if isinstance(j, dict) else None
    return str(d if d is not None else r.reason_phrase)[:300]


def _retry_after(r: httpx.Response) -> float | None:
    raw = r.headers.get("retry-after", "")
    try:
        v = float(raw)
    except ValueError:
        return None
    return v if 0 <= v <= MAX_RETRY_AFTER_S else None
