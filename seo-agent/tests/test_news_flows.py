"""Unified news discovery flows end to end (news_job_flow -> Editorial Calendar + news_ingest_flow, news_train_flow)."""

from __future__ import annotations

import ast
import asyncio
from datetime import timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from app.flows import CRON_FLOWS, SPECS
from app.news.images import Brief, clamp_alt, cover_variants, render_template
from app.runs import RunError
from tests.news_fixtures import JOB, NOW, SRC_BAD, FakeNewsCrew, NewsWeb, news_container, rss, seed

SAFE = {"safe": True, "faces": False, "logos_or_trademarks": False, "text_artifacts": False, "brief_match": 0.8, "alt_text": "Abstract blue grid of connected nodes with a highlighted container block expanding in the centre of the frame", "decorative": False}

RETIRED_NEWS_FLOWS = {
    "news_dispatch_flow",
    "news_style_review_flow",
    "news_draft_flow",
    "news_image_flow",
    "news_playground_flow",
}


def story_embed() -> Any:
    """Deterministic embeddings: feed items titled "Kubernetes …" land close together."""
    from app.embeddings import HashEmbeddings

    h = HashEmbeddings(32)

    async def embed(texts: list[str]) -> list[list[float]]:
        base = await h.embed(texts)
        out = []
        for t, b in zip(texts, base, strict=True):
            if t.startswith("Kubernetes") and "pod resize" in t.lower():
                v = np.random.default_rng(1).normal(size=32) + np.random.default_rng(len(t)).normal(scale=0.05, size=32)
                out.append((v / np.linalg.norm(v)).tolist())
            else:
                out.append(b)
        return out

    return embed


def setup(llm: Any, *, crew: FakeNewsCrew | None = None, enabled: bool = True, image_provider: str = "template", job_cfg: dict[str, Any] | None = None, web: NewsWeb | None = None) -> tuple[Any, NewsWeb, Any]:
    web = web or NewsWeb()
    c = news_container(llm, web, crew or FakeNewsCrew(), enabled=enabled)
    c.deps.extra["news_embed"] = story_embed()
    store = c.deps.extra["news_store"]
    seed(store, job_cfg=job_cfg, image_provider=image_provider)
    return c, web, store


async def run(c: Any, flow: str, inputs: dict[str, Any]) -> dict[str, Any]:
    r = await c.runner.kickoff(flow, inputs, triggered_by="manual")
    return await c.runner.wait(r["run_id"], 60)


def news_run(store: Any, flow_run: dict[str, Any]) -> dict[str, Any]:
    return store.runs[flow_run["state_json"]["news_run_id"]]


def test_retired_news_flows_are_removed_from_registry() -> None:
    assert RETIRED_NEWS_FLOWS.isdisjoint(SPECS)
    assert RETIRED_NEWS_FLOWS.isdisjoint(CRON_FLOWS)
    assert "news_job_flow" in SPECS
    assert "news_ingest_flow" in SPECS
    # The topic classifier ingest serves still needs training (Content topics → Retrain now): kept, schedulable.
    assert "news_train_flow" in SPECS and "news_train_flow" in CRON_FLOWS


async def test_train_flow_trains_the_classifier_and_skips_the_ranker_without_feedback(llm: Any) -> None:
    c, _web, store = setup(llm)
    rng = np.random.default_rng(0)
    for i in range(40):
        k8s = i % 2 == 0
        iid = f"item{i}"
        v = rng.normal(size=32) + (5 if k8s else -5)
        store.items[iid] = {"id": iid, "title": "kubernetes pod" if k8s else "cve exploit", "excerpt": "", "clean_text": "", "embedding": (v / np.linalg.norm(v)).tolist(), "entities": {}, "fetched_at": NOW, "source_id": "s"}
        store.labels.append({"item_id": iid, "topics": ["kubernetes" if k8s else "cybersecurity"], "source": "human"})
    fr = await run(c, "news_train_flow", {"actor": "owner"})
    assert fr["status"] == "succeeded", fr
    res = fr["state_json"]["result"]
    assert res["classifier"]["trained"] and res["classifier"]["promoted"] and not res["ranker"]["trained"]
    assert store.models[-1]["kind"] == "classifier" and store.models[-1]["active"]
    nr = news_run(store, fr)
    assert nr["kind"] == "train" and nr["status"] == "succeeded" and nr["actor"] == "owner"


async def test_happy_path_discovers_story_and_schedules_on_editorial_calendar(llm: Any) -> None:
    c, web, store = setup(llm)
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert fr["status"] == "succeeded", fr
    nr = news_run(store, fr)
    assert nr["status"] == "succeeded" and nr["job_version"] == 3
    steps = [s["step"] for s in store.step_rows]
    for s in ("fetch", "dedupe", "classify", "score", "select", "schedule_calendar"):
        assert s in steps, steps
    assert nr["counters"]["fetched"] == 2 and nr["counters"]["source_errors"] == 1
    assert store.srcs[SRC_BAD]["consecutive_errors"] == 1 and "error" in store.srcs[SRC_BAD]["last_status"]
    clusters = {i["cluster_id"] for i in store.items.values()}
    assert len(clusters) == 1
    assert len(web.scheduled) == 1
    sched = web.scheduled[0]
    assert sched["jobId"] == JOB and sched["output"] == "news" and sched["category"] == "kubernetes"
    assert len(sched["sources"]) >= 1 and "publishDelayMinutes" not in sched  # the web app proposes the time (D-148)
    assert fr["state_json"]["children"][0]["outcome"] == "drafting"
    cands = store.cand_rows
    assert len(cands) == 1 and cands[0]["decision"] == "selected" and set(cands[0]["breakdown"]["features"]) >= {"credibility", "recency", "novelty"}
    assert any(row["level"] == "warning" and "Broken feed" in row["message"] for row in store.log_rows)
    assert web.published == [] and not any(k == "publish" for k, _ in web.calls)
    assert not any(r["flow_name"] == "publish_flow" for r in c.store.rows.values())


async def test_story_goes_to_topic_validation_when_the_web_app_stores_it_as_a_topic(llm: Any) -> None:
    """D-353 ("Same path"): the web app answers with a topic being validated, not a calendar entry; the run says so,
    counts it as handed on, and reports no draft ready."""
    c, web, store = setup(llm)
    web.schedule_answer = {
        "candidateId": "00000000-0000-4000-7000-000000000001",
        "existing": False,
        "outcome": "validating",
        "status": "new",
        "validationStatus": "new",
        "calendarId": None,
        "validation": {"runId": "00000000-0000-4000-8000-000000000001"},
        "targetDate": None,
        "targetTime": None,
        "postId": None,
        "draftId": None,
        "runId": None,
    }
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert fr["status"] == "succeeded", fr
    child = fr["state_json"]["children"][0]
    assert child["outcome"] == "validating" and child["run_id"] is None
    step = next(s for s in store.step_rows if s["step"] == "schedule_calendar")
    assert step["output_count"] == 1
    assert not any(k == "news_notify" and "ready" in str(v) for k, v in web.calls)


async def test_dry_run_schedules_nothing(llm: Any) -> None:
    c, web, store = setup(llm)
    fr = await run(c, "news_job_flow", {"job_id": JOB, "dry_run": True})
    nr = news_run(store, fr)
    assert nr["dry_run"] and nr["trigger"] == "dry_run" and nr["status"] == "succeeded"
    assert web.scheduled == [] and fr["state_json"]["children"][0]["outcome"] == "dry_run"


async def test_dry_run_without_llm_selects_only(llm: Any) -> None:
    c, web, store = setup(llm)
    fr = await run(c, "news_job_flow", {"job_id": JOB, "dry_run": True, "llm": False})
    assert news_run(store, fr)["counters"]["selected"] == 1 and web.scheduled == []


async def test_rerun_is_idempotent_and_a_slot_runs_once(llm: Any) -> None:
    c, web, store = setup(llm)
    await run(c, "news_job_flow", {"job_id": JOB, "slot": "20261110T0130Z", "trigger": "cron"})
    again = await run(c, "news_job_flow", {"job_id": JOB, "slot": "20261110T0130Z", "trigger": "cron"})
    assert again["outputs"]["outcome"] == "skipped"
    assert len(web.scheduled) == 1
    rerun = await run(c, "news_job_flow", {"job_id": JOB})
    nr = news_run(store, rerun)
    assert nr["counters"].get("sources_skipped_interval") == 3


async def test_one_active_run_per_job(llm: Any) -> None:
    c, _web, _store = setup(llm)
    a = await c.runner.kickoff("news_job_flow", {"job_id": JOB}, triggered_by="manual")
    b = await c.runner.kickoff("news_job_flow", {"job_id": JOB}, triggered_by="manual")
    assert b["existing"] and b["run_id"] == a["run_id"]
    await c.runner.wait(a["run_id"], 60)


def test_an_old_llm_cap_in_a_job_is_accepted_and_ignored() -> None:
    from app.news.config import JobConfig

    b = JobConfig.model_validate({"budget": {"llm_daily_usd": 100, "llm_monthly_usd": 5, "image_daily_usd": 0.5}}).budget
    assert not hasattr(b, "llm_daily_usd") and not hasattr(b, "llm_monthly_usd") and b.image_daily_usd == 0.5


async def test_kill_switch_off_runs_nothing(llm: Any) -> None:
    c, web, store = setup(llm, enabled=False)
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert news_run(store, fr)["status"] == "skipped" and not any(k == "news_fetch" for k, _ in web.calls)


async def test_calendar_callback_error_marks_child_failed_and_retries(llm: Any) -> None:
    web = NewsWeb(schedule_error="calendar unavailable")
    c, web, store = setup(llm, web=web)
    first = await run(c, "news_job_flow", {"job_id": JOB})
    assert first["state_json"]["children"][0]["outcome"] == "failed" and web.scheduled == []
    rid = first["state_json"]["news_run_id"]
    web.schedule_error = None
    retry = await run(c, "news_job_flow", {"job_id": JOB, "retry_of": rid, "trigger": "retry"})
    assert len(web.scheduled) == 1 and news_run(store, retry)["parent_run_id"] == rid


async def test_digest_mode_schedules_one_digest_item_for_several_stories(llm: Any) -> None:
    web = NewsWeb()
    web.feeds["https://feeds.example.org/k8s.xml"] = rss(
        [
            ("Kubernetes 1.35 released with stable in-place pod resize", "https://blog.example.org/k8s-135", "pod resize story"),
            ("Terraform adds a new provider lock format", "https://blog.example.org/tf", "terraform kubernetes provider lock file format change for platform teams"),
        ]
    )
    c, web, store = setup(llm, web=web, job_cfg={"min_score": 0.0})
    store.jobs[JOB]["mode"] = "daily_digest"
    fr = await run(c, "news_job_flow", {"job_id": JOB})
    assert fr["status"] == "succeeded"
    assert len(web.scheduled) == 1 and web.scheduled[0]["mode"] == "digest" and len(web.scheduled[0]["clusterIds"]) >= 2


async def test_news_ingest_flow_fetches_and_clusters_sources(llm: Any) -> None:
    c, _web, store = setup(llm)
    fr = await run(c, "news_ingest_flow", {})
    assert fr["status"] == "succeeded" and fr["state_json"]["result"]["new"] == 2
    assert len(store.items) == 2


async def test_news_ingest_short_circuits_dedupe_and_classify_when_no_new_items_or_backlog(llm: Any, monkeypatch: Any) -> None:
    from app.news import desk as nd
    from app.news.config import NewsSettings
    from app.news.runlog import RunRecorder

    c, web, store = setup(llm)
    # Mark all sources recently fetched so fetch_sources produces 0 new items.
    for s in store.srcs.values():
        s["last_fetch_at"] = NOW - timedelta(minutes=5)
        s["fetch_interval_minutes"] = 60
    # Seed an already-clustered item with matching embedding dimension (no backlog).
    await store.save_cluster({"id": "c-done", "title": "Existing", "status": "new", "first_seen": NOW - timedelta(hours=1), "last_seen": NOW - timedelta(hours=1)})
    store.items["i-done"] = {
        "id": "i-done",
        "source_id": next(iter(store.srcs)),
        "url_hash": "u1",
        "content_hash": "ch1",
        "minhash": None,
        "embedding": [1.0, 0.0, 0.0, 0.0],
        "cluster_id": "c-done",
        "duplicate_of": None,
        "title": "Existing",
        "excerpt": "Already clustered",
        "entities": {},
        "published_at": NOW - timedelta(hours=1),
        "fetched_at": NOW - timedelta(hours=1),
    }

    embed_calls: list[list[str]] = []

    async def fake_embed(texts: list[str]) -> list[list[float]]:
        embed_calls.append(list(texts))
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]

    async def fail_dedupe(*_a: Any, **_k: Any) -> list[str]:
        raise AssertionError("dedupe_and_cluster should be skipped when there are 0 new items and no backlog")

    async def fail_classify(*_a: Any, **_k: Any) -> None:
        raise AssertionError("classify_and_novelty should be skipped when there are 0 touched clusters")

    monkeypatch.setattr(nd, "dedupe_and_cluster", fail_dedupe)
    monkeypatch.setattr(nd, "classify_and_novelty", fail_classify)

    d = nd.DeskDeps(store=store, web=web, llm=llm, embed=fake_embed, retriever=None, settings=c.deps.settings, news=NewsSettings(), clock=lambda: NOW, extra={"news_embedding_dim": 4})
    res = await nd.ingest(d, RunRecorder(store, "run-empty"), force=False, llm_ok=False)
    assert res == {"new": 0, "clusters": []}
    assert [s["step"] for s in store.step_rows if s["run_id"] == "run-empty"] == ["fetch"]
    assert embed_calls == []

    # With a stale-dimension embedding (model change backlog), ingest runs dedupe to re-embed and still skips classify.
    monkeypatch.undo()
    monkeypatch.setattr(nd, "classify_and_novelty", fail_classify)
    store.items["i-done"]["embedding"] = [0.6, 0.8]
    res_stale = await nd.ingest(d, RunRecorder(store, "run-stale"), force=False, llm_ok=False)
    assert res_stale == {"new": 0, "clusters": []}
    assert [s["step"] for s in store.step_rows if s["run_id"] == "run-stale"] == ["fetch", "dedupe"]
    assert len(store.items["i-done"]["embedding"]) == 4

    # With an unclustered leftover item, ingest runs dedupe and classify.
    monkeypatch.undo()
    store.items["i-left"] = {**store.items["i-done"], "id": "i-left", "url_hash": "u2", "content_hash": "ch2", "cluster_id": None, "title": "Leftover item"}
    res2 = await nd.ingest(d, RunRecorder(store, "run-leftover"), force=False, llm_ok=False)
    assert res2["new"] == 0 and len(res2["clusters"]) == 1
    assert [s["step"] for s in store.step_rows if s["run_id"] == "run-leftover"] == ["fetch", "dedupe", "classify"]
    assert store.items["i-left"]["cluster_id"] is not None


async def test_the_one_dispatcher_starts_due_jobs_once_per_slot(llm: Any) -> None:
    from app.news.dispatch import dispatch_jobs

    c, _web, store = setup(llm)
    store.jobs[JOB]["cron"] = "0 6 * * *"
    store.jobs[JOB]["timezone"] = "UTC"
    hour = timedelta(minutes=60)
    d1 = await dispatch_jobs(store, c.runner, enabled=True, now=NOW + timedelta(minutes=1), catchup=hour)
    assert d1["checked"] == 1 and [f["slot"] for f in d1["fired"]] == ["20261110T0600Z"] and not d1["fired"][0]["error"]
    await c.runner.wait(d1["fired"][0]["run_id"], 60)
    flow_runs = len(c.store.rows)
    for minutes in (2, 30, 59):
        assert (await dispatch_jobs(store, c.runner, enabled=True, now=NOW + timedelta(minutes=minutes), catchup=hour))["fired"] == []
    assert len(c.store.rows) == flow_runs
    assert store.jobs[JOB]["next_run_at"] is not None
    assert (await dispatch_jobs(store, c.runner, enabled=False, now=NOW, catchup=hour))["skipped"]
    store.jobs[JOB]["cron"] = "not a cron"
    bad = await dispatch_jobs(store, c.runner, enabled=True, now=NOW, catchup=hour)
    assert bad["fired"] == [] and bad["errors"][0]["job"] == JOB


async def test_two_dispatchers_in_the_same_tick_start_one_run(llm: Any) -> None:
    """Phase 02 G-RUN-9: both read slot_ran before either run exists; the key (job and slot) makes it one run."""
    from app.news.dispatch import dispatch_jobs

    c, _web, store = setup(llm)
    store.jobs[JOB]["cron"] = "0 6 * * *"
    store.jobs[JOB]["timezone"] = "UTC"
    now = NOW + timedelta(minutes=1)
    a, b = await asyncio.gather(*(dispatch_jobs(store, c.runner, enabled=True, now=now, catchup=timedelta(minutes=60)) for _ in range(2)))
    fired = a["fired"] + b["fired"]
    assert len({f["run_id"] for f in fired}) == 1 and not any(f["error"] for f in fired)
    assert len([r for r in c.store.rows.values() if r["flow_name"] == "news_job_flow"]) == 1
    assert next(r for r in c.store.rows.values() if r["flow_name"] == "news_job_flow")["idempotency_key"] == f"news:{JOB}:20261110T0600Z"
    await c.runner.wait(fired[0]["run_id"], 60)


async def test_every_due_content_flow_starts_with_info_logging_on(llm: Any, caplog: Any) -> None:
    import logging

    from app.news.dispatch import dispatch_jobs

    c, _web, store = setup(llm)
    second = "b" * 8 + JOB[8:]
    store.jobs[second] = {**store.jobs[JOB], "id": second, "name": "Second content flow"}
    for j in (JOB, second):
        store.jobs[j]["cron"] = "0 6 * * *"
        store.jobs[j]["timezone"] = "UTC"
    with caplog.at_level(logging.INFO, logger="seo_agent.news.dispatch"):
        out = await dispatch_jobs(store, c.runner, enabled=True, now=NOW + timedelta(minutes=1), catchup=timedelta(minutes=60))
    assert out["checked"] == 2 and {f["job"] for f in out["fired"]} == {JOB, second}
    assert all(f["run_id"] and not f["error"] for f in out["fired"])
    fired = [r for r in caplog.records if getattr(r, "event", None) == "job_fired"]
    assert len(fired) == 2 and {getattr(r, "job_name", None) for r in fired} == {store.jobs[JOB]["name"], "Second content flow"}
    for f in out["fired"]:
        await c.runner.wait(f["run_id"], 60)


def test_log_fields_never_collide_with_log_record_attributes() -> None:
    import logging

    from app.logs import log_fields

    safe = log_fields({"job": "1", "name": "n", "msg": "m", "args": 1, "slot": "s"}, "job")
    assert safe == {"job": "1", "job_name": "n", "job_msg": "m", "job_args": 1, "slot": "s"}
    logging.getLogger("t").makeRecord("t", logging.INFO, "f", 1, "x", None, None, extra=safe)


async def test_the_dispatch_endpoint_starts_crew_jobs_too(llm: Any) -> None:
    from httpx import ASGITransport, AsyncClient

    from app.main import create_app
    from tests.test_console import AUTH

    c, _web, store = setup(llm)
    store.jobs[JOB]["cron"] = "0 6 * * *"
    store.jobs[JOB]["timezone"] = "UTC"
    c.clock = lambda: NOW + timedelta(minutes=1)
    app = create_app(c)
    async with app.router.lifespan_context(app), AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as client:
        r = (await client.post("/schedules/dispatch", headers=AUTH)).json()
        assert r["jobs"]["checked"] == 1 and r["jobs"]["fired"][0]["slot"] == "20261110T0600Z"
        await c.runner.wait(r["jobs"]["fired"][0]["run_id"], 60)


# --- the no-auto-publish guard --------------------------------------------------------------------------------------

NEWS_CODE = [Path("app/flows/news.py"), *sorted(Path("app/news").glob("*.py"))]


def test_no_code_path_from_news_to_publishing() -> None:
    for p in NEWS_CODE:
        tree = ast.parse(p.read_text())
        for node in ast.walk(tree):
            if isinstance(node, ast.Attribute):
                assert node.attr not in {"publish", "verify", "submit", "decide"}, f"{p}: .{node.attr}"
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                assert node.value not in {"publish_flow", "approval"}, f"{p}: {node.value!r}"
            if isinstance(node, ast.ImportFrom):
                assert node.module not in {"flows.publish", "services.review", "..services.review"} and not (node.module or "").endswith(("publish", "review")), f"{p}: import {node.module}"


async def test_news_flows_cannot_start_publish_flow(llm: Any) -> None:
    c, _web, _store = setup(llm)
    for trig in ("flow", "manual", "cron", "mcp"):
        with pytest.raises(RunError):
            await c.runner.kickoff("publish_flow", {"draft_id": "22222222-2222-4222-8222-222222222222", "approval_id": "x", "accepted_change_ids": []}, triggered_by=trig)


# --- images (unit) --------------------------------------------------------------------------------------------------


def test_template_and_optimised_variants_strip_metadata() -> None:
    import io

    from PIL import Image

    data = render_template(Brief(title="Kubernetes 1.35 makes in-place pod resize stable", category_label="Kubernetes", tone="sky", subject="x", seed_key="a"))
    assert render_template(Brief(title="t" * 20, category_label="K", tone="sky", subject="x", seed_key="a")) == render_template(Brief(title="t" * 20, category_label="K", tone="sky", subject="x", seed_key="a"))
    src = io.BytesIO()
    im = Image.open(io.BytesIO(data))
    exif = Image.Exif()
    exif[0x010F] = "SecretCam"
    im.convert("RGB").save(src, "JPEG", exif=exif)
    assert b"SecretCam" in src.getvalue()
    v = cover_variants(src.getvalue(), ai_generated=False)
    assert {k: (w, h) for k, (_b, w, h) in v.items()} == {"og": (1200, 630), "hero": (1600, 900), "w800": (800, 450), "w400": (400, 225)}
    out = Image.open(io.BytesIO(v["og"][0]))
    assert out.format == "WEBP" and not out.getexif() and b"SecretCam" not in v["og"][0]


def test_alt_text_clamp() -> None:
    t, ok = clamp_alt("word " * 40)
    assert len(t) <= 125 and ok is not None
    t2, ok2 = clamp_alt("Abstract blue grid of connected nodes with a highlighted container block expanding in the centre")
    assert ok2 and t2.endswith(".")


_ = asyncio


# --- MCP (news tools) -----------------------------------------------------------------------------------------------


async def test_news_mcp_tools_read_run_and_reject_but_never_approve(llm: Any) -> None:
    from mcp.shared.memory import create_connected_server_and_client_session

    from app.mcp import create_edge_app
    from tests.test_mcp import as_admin

    c, web, store = setup(llm)
    await run(c, "news_job_flow", {"job_id": JOB})
    app = create_edge_app(c)
    async with as_admin(["seo:read", "seo:flows", "seo:review:reject"]), create_connected_server_and_client_session(app.state.admin) as s:
        names = {t.name for t in (await s.list_tools()).tools}
        assert {"list_content_flows", "get_content_flow", "get_news_run", "run_content_flow", "reject_news_draft"} <= names
        assert not [n for n in names if "job" in n and n != "list_media_jobs"]  # news jobs became content flows; media jobs are D-210
        assert not [n for n in names if "approve" in n or "publish" in n]
        flows = (await s.call_tool("list_content_flows", {})).structuredContent
        assert flows["flows"][0]["id"] == JOB and flows["admin_url"].endswith("/admin/crewai/flows")
        one = (await s.call_tool("get_content_flow", {"flow_id": JOB})).structuredContent
        assert one["edit_url"].endswith(f"/admin/crewai/flows/content/{JOB}")
        runs = (await s.call_tool("list_news_runs", {"flow_id": JOB})).structuredContent
        assert runs["runs"][0]["flow_id"] == JOB and "job_id" not in runs["runs"][0]
        detail = (await s.call_tool("get_news_run", {"run_id": runs["runs"][0]["id"]})).structuredContent
        assert any(st["step"] == "select" for st in detail["steps"]) and "untrusted" in str(detail["logs"]).lower()
        assert detail["run_url"].endswith(f"/admin/crewai/runs/{runs['runs'][0]['id']}")
        r = await s.call_tool("run_content_flow", {"flow_id": JOB})
        assert not r.isError and r.structuredContent["runs_url"].endswith(f"/admin/crewai/runs?content={JOB}")
        await c.runner.wait(r.structuredContent["run_id"], 60)
        bad = await s.call_tool("kickoff_flow", {"flow_name": "news_draft_flow", "inputs": {}})
        assert bad.isError
    assert web.published == []
    async with create_connected_server_and_client_session(app.state.public) as s:
        store.posts["p1"] = {"collection": "news", "status": "published", "title": "Kubernetes 1.35 resize", "path": "/news/k8s-135", "body": "pod resize", "description": "d", "published_at": NOW, "updated_at": None}
        res = (await s.call_tool("search_news", {"query": "resize", "since": "2026-11-01"})).structuredContent
        assert res["results"][0]["url"].endswith("/news/k8s-135")


async def test_robots_refused_feeds_are_counted_apart_from_other_failures(llm: Any) -> None:
    """Phase 04: a feed the site's robots.txt refuses is a source error and also counted as robots-blocked."""
    web = NewsWeb()
    web.robots_refused = {u for u in web.feeds}
    c, web, store = setup(llm, web=web)
    fr = await run(c, "news_ingest_flow", {"actor": "owner"})
    assert fr["status"] == "succeeded", fr
    counters = news_run(store, fr)["counters"]
    assert counters.get("sources_robots_blocked", 0) == len(web.robots_refused) >= 1
    assert counters["source_errors"] >= counters["sources_robots_blocked"]
