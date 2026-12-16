"""Fixtures for the news desk tests: feeds (labelled test data, not real articles), a fake web app with the news
callbacks and a seeded in-memory store."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from app.main import memory_container
from tests.conftest import FakeWebApp, settings

JOB = "44444444-4444-4444-8444-444444444444"
SRC_A = "55555555-5555-4555-8555-555555555551"
SRC_B = "55555555-5555-4555-8555-555555555552"
SRC_BAD = "55555555-5555-4555-8555-555555555553"
NOW = datetime(2026, 11, 10, 6, 0, tzinfo=UTC)

# Test fixture text (written for these tests; it describes a fictional release in plain words).
K8S_TEXT = (
    "The Kubernetes project released version 1.35 today. In-place pod resize has graduated to stable, so operators can change "
    "the CPU and memory of a running container without recreating the pod. The release contains 42 enhancements in total. "
    "The kubelet now reports resize status through the pod status field. Cluster administrators should check that their "
    "container runtime supports the resize API before relying on it in production."
)
K8S_TEXT_B = (
    "Kubernetes 1.35 is out. The biggest change for platform teams is that in-place pod resize is now stable after several "
    "releases in beta. The project counts 42 enhancements in this cycle, including the stable resize feature and changes to "
    "how the kubelet reports resize progress."
)


def rss(items: list[tuple[str, str, str]]) -> str:
    body = "".join(f"<item><title>{t}</title><link>{u}</link><description>{d}</description><pubDate>Tue, 10 Nov 2026 04:00:00 GMT</pubDate></item>" for t, u, d in items)
    return f'<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture feed</title>{body}</channel></rss>'


def atom(items: list[tuple[str, str, str]]) -> str:
    body = "".join(f'<entry><title>{t}</title><link rel="alternate" href="{u}"/><updated>2026-11-10T04:30:00Z</updated><content type="html">{d}</content></entry>' for t, u, d in items)
    return f'<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Releases</title>{body}</feed>'


FEEDS = {
    "https://feeds.example.org/k8s.xml": rss([("Kubernetes 1.35 released with stable in-place pod resize", "https://blog.example.org/k8s-135?utm_source=rss", K8S_TEXT)]),
    "https://releases.example.net/k8s.atom": atom([("Kubernetes v1.35: in-place pod resize goes stable", "https://releases.example.net/kubernetes/v1.35", K8S_TEXT_B)]),
}


@dataclass
class NewsWeb(FakeWebApp):
    feeds: dict[str, str] = field(default_factory=lambda: dict(FEEDS))
    failing: set[str] = field(default_factory=lambda: {"https://broken.example.com/feed.xml"})
    news_notes: list[dict[str, Any]] = field(default_factory=list)
    robots_refused: set[str] = field(default_factory=set)  # feeds the web app refuses by robots.txt (Phase 04)
    ideas: list[dict[str, Any]] = field(default_factory=list)  # what POST /jobs/ideas picks (content ideas intake)
    idea_calls: list[dict[str, Any]] = field(default_factory=list)
    scheduled: list[dict[str, Any]] = field(default_factory=list)
    schedule_error: str | None = None
    schedule_answer: dict[str, Any] | None = None  # D-353: the web app's answer when it stores the story as a topic

    async def news_schedule_calendar(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("news_schedule_calendar", body.get("title", "")))
        if self.schedule_error:
            raise RuntimeError(self.schedule_error)
        self.scheduled.append(body)
        if self.schedule_answer is not None:
            return dict(self.schedule_answer)
        n = len(self.scheduled)
        return {
            "calendarId": f"00000000-0000-4000-7000-{n:012d}",
            "existing": False,
            "targetDate": "2026-11-10",
            "targetTime": "12:00",
            "postId": f"00000000-0000-4000-9000-{n:012d}",
            "draftId": f"00000000-0000-4000-8000-{n:012d}",
            "runId": f"00000000-0000-4000-6000-{n:012d}",
        }

    async def jobs_draft_ideas(self, body: dict[str, Any]) -> dict[str, Any]:
        self.idea_calls.append(body)
        picked = self.ideas[: body["limit"]]
        if body.get("dryRun"):
            return {"ideas": [{"ideaId": i["id"], "title": i["title"]} for i in picked], "considered": len(self.ideas)}
        return {"ideas": [{"ideaId": i["id"], "title": i["title"], "calendarId": f"cal-{i['id']}", "draftId": f"draft-{i['id']}", "runId": f"run-{i['id']}"} for i in picked], "considered": len(self.ideas)}

    async def news_fetch(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("news_fetch", body["url"]))
        u = body["url"]
        if u in self.failing:
            return {"status": 503, "error": "upstream 503"}
        if u in self.robots_refused:
            return {"status": 0, "error": f"robots.txt of {u.split('/')[2]} does not allow fetching this path.", "robots": "disallowed"}
        if u in self.feeds:
            return {"status": 200, "finalUrl": u, "headers": {"etag": '"v1"'}, "body": self.feeds[u]}
        return {"status": 404, "error": "not found"}

    async def news_site_signals(self) -> dict[str, Any]:
        return {"topArticles": [{"path": "/blog/ingress-tls", "clicks28": 210}], "queries": [{"query": "kubernetes pod resize", "impressions": 300}]}

    async def news_notify(self, body: dict[str, Any]) -> dict[str, Any]:
        self.news_notes.append(body)
        return {"sent": False, "reason": "no recipients"}

    async def news_collect_performance(self) -> dict[str, Any]:
        return {"rows": 0}


def seed(store: Any, *, job_cfg: dict[str, Any] | None = None, image_provider: str = "template", enabled: bool = True) -> None:
    store.settings = {"max_drafts_per_day": 10}
    store.jobs[JOB] = {"id": JOB, "name": "Cloud native daily", "enabled": enabled, "cron": "0 7 * * *", "timezone": "Asia/Kolkata", "mode": "single_stories", "writing_profile_key": "news-default", "image_profile_key": "cover-template", "review_priority": 50, "version": 3, "config": {"length_min_words": 150, "length_max_words": 900, "min_score": 0.2, "max_articles_per_run": 3, "image": {"enabled": True}, **(job_cfg or {})}}
    store.writing.append({"id": "w1", "key": "news-default", "version": 1, "status": "active", "name": "Default", "required_sections": ["Why it matters"], "banned_phrases": ["game-changer", "in today's fast-paced world"], "system_style": "Plain, direct.", "structure_template": "", "tone": "neutral", "audience": "engineers"})
    store.imaging.append({"id": "i1", "key": "cover-template", "version": 1, "status": "active", "name": "Template", "provider": image_provider, "template_fallback": True, "variants": 2, "style_prompt": "flat vector", "negative_prompt": ""})
    for sid, name, url, typ, cred in ((SRC_A, "Example blog", "https://feeds.example.org/k8s.xml", "rss", 0.9), (SRC_B, "Example releases", "https://releases.example.net/k8s.atom", "github_releases", 0.95), (SRC_BAD, "Broken feed", "https://broken.example.com/feed.xml", "rss", 0.5)):
        store.srcs[sid] = {"id": sid, "name": name, "url": url, "type": typ, "credibility": cred, "enabled": True, "fetch_interval_minutes": 60, "last_fetch_at": None, "fetch_count": 0, "error_count": 0, "consecutive_errors": 0, "avg_items": 0, "items_total": 0, "created_at": NOW - timedelta(days=3)}
    store.topic_rows += [{"slug": "kubernetes", "label": "Kubernetes", "category_slug": "kubernetes", "keywords": ["kubernetes", "kubelet", "pod"], "tags": ["kubernetes"], "enabled": True}, {"slug": "cybersecurity", "label": "Security", "category_slug": "cybersecurity", "keywords": ["cve", "vulnerability"], "tags": ["security"], "enabled": True}]


def news_container(llm: Any, web: NewsWeb, *, enabled: bool = True, **kw: Any) -> Any:
    c = memory_container(settings(**kw), llm=llm, web=web)
    store = c.deps.extra["news_store"]
    store.clock = lambda: NOW
    c.deps.extra["clock"] = lambda: NOW
    c.deps.extra["env"] = {"NEWS_DESK_ENABLED": "true" if enabled else "false"}
    return c
