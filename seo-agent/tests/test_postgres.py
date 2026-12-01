"""Tests against a real PostgreSQL with pgvector: seo_flow_runs (one active run per flow + target), CrewAI's Postgres
persistence, session advisory locks across connections, the orphan sweep, a full flow run, the pgvector index
(schema, incremental reindex, retrieval cites the right article) and the usage/ask tables.

Database: SEO_AGENT_TEST_DATABASE_URL (CI: the pgvector/pgvector:pg18 service container), else testcontainers when a
Docker daemon is available, else the module is skipped. Each test gets a fresh schema.
"""

from __future__ import annotations

import os
import uuid
from collections.abc import AsyncIterator

import pytest

from tests.moks_cms import www

pytestmark = pytest.mark.postgres

# Minimal copies of the web app tables these tests touch (the real DDL is moks-cms/src/db/migrations/0012, 0016, 0036).
DDL = """
create extension if not exists vector;
create table post (id uuid primary key, collection text not null, slug text not null, title text not null, status text not null, deleted_at timestamptz, category text not null default '');
create table seo_drafts (id uuid primary key);
create table seo_llm_usage (id uuid primary key default gen_random_uuid(), at timestamptz not null default now(), provider text not null, model text not null,
  purpose text not null, prompt_version text not null, mode text not null default 'sync', request_id text, input_tokens int not null default 0,
  output_tokens int not null default 0, cache_read_tokens int not null default 0, cache_write_tokens int not null default 0,
  cost_usd double precision not null default 0, latency_ms int, outcome text not null, error_code text, draft_id uuid references seo_drafts(id) on delete set null);
create table seo_flow_runs (run_id uuid primary key, flow_name text not null, target_id text not null, draft_id uuid,
  status text not null check (status in ('queued','running','succeeded','failed','cancelled','paused_budget')), current_step text, state_json jsonb,
  inputs jsonb not null default '{}', outputs jsonb, error text, tokens integer not null default 0, cost_usd double precision not null default 0,
  started_at timestamptz not null default now(), finished_at timestamptz, updated_at timestamptz not null default now(),
  triggered_by text not null check (triggered_by in ('cron','manual','approval','flow','mcp')), correlation_id text, actor text);
create unique index seo_flow_runs_one_active on seo_flow_runs (flow_name, target_id) where status in ('queued','running');
create table seo_flow_run_steps (id bigserial primary key, run_id uuid not null references seo_flow_runs(run_id) on delete cascade, seq integer not null,
  step text not null, status text not null default 'running', started_at timestamptz not null default now(), finished_at timestamptz, error text,
  detail jsonb not null default '{}');
create table seo_flow_run_logs (id bigserial primary key, run_id uuid not null references seo_flow_runs(run_id) on delete cascade, step text,
  level text not null default 'info', logger text, event text, message text not null, context jsonb not null default '{}', at timestamptz not null default now());
create table seo_flow_run_calls (id bigserial primary key, run_id uuid not null references seo_flow_runs(run_id) on delete cascade, step text, agent text,
  purpose text, model text, outcome text not null default 'ok', input_tokens integer not null default 0, output_tokens integer not null default 0,
  cost_usd double precision not null default 0, latency_ms integer, system text, prompt text, response text, error text, at timestamptz not null default now());
create table seo_ask_log (id bigserial primary key, at timestamptz not null default now(), question text not null, normalized text not null, ip_hash text,
  outcome text not null, citations jsonb not null default '[]', cached boolean not null default false, cost_usd double precision not null default 0, index_version text,
  retrieval jsonb, prompt_version text);
create table seo_ask_gaps (id bigserial primary key, normalized text not null unique, sample_question text not null, asked int not null default 1,
  first_seen timestamptz not null default now(), last_seen timestamptz not null default now(), status text not null default 'open');
"""


def _url() -> str | None:
    if os.environ.get("SEO_AGENT_TEST_DATABASE_URL"):
        return os.environ["SEO_AGENT_TEST_DATABASE_URL"]
    try:
        from testcontainers.postgres import PostgresContainer
    except ImportError:
        return None
    try:
        c = PostgresContainer("pgvector/pgvector:0.8.1-pg18", driver=None)
        c.start()
    except Exception:
        return None
    os.environ["SEO_AGENT_TEST_DATABASE_URL"] = c.get_connection_url()
    return c.get_connection_url()


@pytest.fixture
async def pool() -> AsyncIterator[object]:
    url = _url()
    if not url:
        pytest.skip("no PostgreSQL with pgvector (set SEO_AGENT_TEST_DATABASE_URL or run a Docker daemon)")
    import psycopg
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool

    schema = f"t_{uuid.uuid4().hex[:10]}"
    async with await psycopg.AsyncConnection.connect(url, autocommit=True) as c:
        try:
            await c.execute("create extension if not exists vector")
        except psycopg.Error:  # no pgvector on this server: the flow/run tests still run, the vector ones skip
            os.environ["SEO_AGENT_TEST_NO_VECTOR"] = "1"
        await c.execute(f"create schema {schema}")
    p = AsyncConnectionPool(url, min_size=1, max_size=4, open=False, kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None, "options": f"-c search_path={schema},public"})
    await p.open(wait=True)
    async with p.connection() as c:
        for stmt in DDL.split(";"):
            if stmt.strip() and "create extension" not in stmt:
                await c.execute(stmt)
    yield p
    await p.close()
    async with await psycopg.AsyncConnection.connect(url, autocommit=True) as c:
        await c.execute(f"drop schema {schema} cascade")


async def test_flow_runs_one_active_per_target_persistence_and_sweep(pool) -> None:
    from psycopg.rows import dict_row
    from psycopg_pool import ConnectionPool

    from app.runs import PgFlowPersistence, PgRunStore, RunConflict
    from app.state import OptimizeState

    store = PgRunStore(pool)
    rid = str(uuid.uuid4())
    row = {"run_id": rid, "flow_name": "gsc_sync_flow", "target_id": "site", "status": "queued", "inputs": {}, "triggered_by": "cron"}
    await store.create(row)
    with pytest.raises(RunConflict) as e:
        await store.create({**row, "run_id": str(uuid.uuid4())})
    assert str(e.value.existing["run_id"]) == rid
    # CrewAI's persistence (sync pool) writes the typed state per step
    search_path = pool.kwargs["options"]
    sync = ConnectionPool(_url(), min_size=1, max_size=1, kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None, "options": search_path})
    try:
        pers = PgFlowPersistence().bind(sync)
        pers.save_state(rid, "run_job", OptimizeState(id=rid, cost_usd=0.25, tokens=900, outcome="done"))
        assert pers.load_state(rid)["outcome"] == "done"
    finally:
        sync.close()
    got = await store.get(rid)
    assert got["current_step"] == "run_job" and got["tokens"] == 900 and float(got["cost_usd"]) == 0.25
    assert await store.statuses([rid, str(uuid.uuid4())]) == {rid: "queued"}
    assert [str(r["run_id"]) for r in await store.active_runs(0)] == [rid] and await store.active_runs(3600) == []
    assert float((await store.active_runs(0))[0]["age_s"]) >= 0
    swept = await store.fail_orphan(rid)
    assert swept is not None and str(swept["run_id"]) == rid and (await store.get(rid))["status"] == "failed"
    assert await store.fail_orphan(rid) is None  # already ended: another agent's sweep changes nothing
    await store.create({**row, "run_id": str(uuid.uuid4())})  # the slot is free again


async def test_advisory_locks_exclude_across_connections(pool) -> None:
    from app.runs import PgAdvisoryLocks

    locks = PgAdvisoryLocks(_url())
    a = await locks.acquire(f"optimize_article_flow:{uuid.uuid4()}:x")
    assert a is not None
    key = f"report_flow:{uuid.uuid4()}"
    h1 = await locks.acquire(key)
    assert h1 is not None and await locks.acquire(key) is None  # a second session cannot take it
    await locks.release(h1)
    h2 = await locks.acquire(key)  # closing the session released it
    assert h2 is not None
    await locks.release(h2)
    await locks.release(a)


async def test_an_agent_sweeps_only_the_runs_whose_lock_nobody_holds(pool) -> None:
    """D-105, several agents: a run whose advisory lock another agent's session holds is alive; once that session is
    gone, any agent's sweep fails it (app/runs.py FlowRunner.recover)."""
    from app.flows import SPECS
    from app.flows.base import Deps
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.runs import FlowRunner, PgAdvisoryLocks, PgRunStore
    from tests.conftest import FakeWebApp, settings

    store = PgRunStore(pool)
    deps = Deps(settings=settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=FakeWebApp(), retriever=None, store=store)
    locks = PgAdvisoryLocks(_url())
    sweeper = FlowRunner(SPECS, store, locks, lambda: None, deps)  # type: ignore[arg-type, return-value]
    rid, target = str(uuid.uuid4()), f"site-{uuid.uuid4()}"
    await store.create({"run_id": rid, "flow_name": "gsc_sync_flow", "target_id": target, "status": "running", "inputs": {}, "triggered_by": "cron"})
    held = await locks.acquire(FlowRunner.lock_key("gsc_sync_flow", target))  # the agent running it
    assert held is not None
    assert await sweeper.recover(grace_s=0) == [] and (await store.get(rid))["status"] == "running"
    await locks.release(held)  # that agent is gone: its session closed
    assert await sweeper.recover(grace_s=0) == [rid] and (await store.get(rid))["status"] == "failed"


async def test_a_flow_runs_on_postgres_end_to_end(pool) -> None:
    from psycopg.rows import dict_row
    from psycopg_pool import ConnectionPool

    from app.flows import SPECS, check_kickoff
    from app.flows.base import Deps
    from app.llm import FakeLlm, MemorySpendStore, UsageLedger
    from app.runs import FlowRunner, PgAdvisoryLocks, PgFlowPersistence, PgRunStore
    from tests.conftest import FakeWebApp, settings

    sync = ConnectionPool(_url(), min_size=1, max_size=1, kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None, "options": pool.kwargs["options"]})
    try:
        web = FakeWebApp()
        store = PgRunStore(pool)
        deps = Deps(settings=settings(), llm=FakeLlm(UsageLedger(MemorySpendStore())), web=web, retriever=None, store=store)
        runner = FlowRunner(SPECS, store, PgAdvisoryLocks(_url()), lambda: PgFlowPersistence().bind(sync), deps, policy=check_kickoff)
        r = await runner.kickoff("tech_audit_flow", {}, triggered_by="cron")
        done = await runner.wait(r["run_id"], 30)
        assert done["status"] == "succeeded" and done["current_step"] == "record_stats" and done["state_json"]["result"]["rows"] == 42
        assert web.jobs[0][0] == "technical_scan"
    finally:
        sync.close()


async def test_ask_log_records_without_ip_and_gaps_count_up(pool) -> None:
    from app.ask import PgAskLog

    log = PgAskLog(pool)
    row = {"question": "volcano gpu?", "normalized": "volcano gpu", "ip_hash": None, "outcome": "fallback", "citations": [], "cached": False, "cost_usd": 0.0, "index_version": "v"}
    await log.record(row)
    await log.record(row)
    async with pool.connection() as c:
        g = await (await c.execute("select asked from seo_ask_gaps where normalized = 'volcano gpu'")).fetchone()
        cols = [r["column_name"] for r in await (await c.execute("select column_name from information_schema.columns where table_name = 'seo_ask_log'")).fetchall()]
    assert g["asked"] == 2 and "ip" not in cols


# --- v5: hybrid retrieval ---------------------------------------------------------------------------------------------


# --- v5: the ML store against the real migration 0019 ------------------------------------------------------------------

MIGRATION_0019 = "src/db/migrations/0019_seo_v5_ml.sql"


async def test_ml_store_roundtrip_on_migration_0019(pool) -> None:
    from datetime import date

    from app.seo_ml import train as tr
    from app.seo_ml.store import PgMlStore

    async with pool.connection() as c:
        await c.execute("create table seo_query_intents (query text primary key, intent text not null, source text not null, model text, classified_at timestamptz not null default now())")
        await c.execute("create table seo_query_clusters (query text primary key, cluster_id integer not null, parent_topic text not null, computed_at timestamptz not null default now())")
        await c.execute("create table seo_gsc_daily_totals (date date, search_type text, clicks bigint, impressions bigint, ctr float8, position float8)")
        await c.execute("create table seo_gsc_page_daily (date date, page text, search_type text, device text, country text, clicks bigint, impressions bigint, ctr float8, position float8)")
        await c.execute("create table setting (key text primary key, value jsonb not null)")
        for stmt in www(MIGRATION_0019).read_text().split("--> statement-breakpoint"):
            if stmt.strip():
                await c.execute(stmt)
        await c.execute("insert into seo_query_intents (query, intent, source, prompt_version) values ('helm vs kustomize', 'comparison', 'llm', 'seo-intent-v1'), ('old', 'informational', 'llm', 'seo-intent-v0')")
        await c.execute("insert into seo_gsc_daily_totals values ('2026-11-08', 'web', 1, 1, 1, 1)")
        await c.execute("insert into seo_gsc_page_daily values ('2026-11-08', '/a', 'web', 'mobile', 'ind', 3, 30, 0.1, 5), ('2026-11-08', '/a', 'web', 'desktop', 'ind', 2, 20, 0.1, 5)")
        await c.execute("""insert into setting values ('seo', '{"weights": {"effort": 9}}')""")
    s = PgMlStore(pool)
    assert await s.latest_gsc_date() == date(2026, 11, 8)
    assert (await s.page_daily(date(2026, 11, 1)))[0]["clicks"] == 5  # devices summed
    assert (await s.current_weights())["effort"] == 9
    # registry: activation, deactivation, one active per kind
    r1 = await tr.register(s, "decay", n=3, model_metrics={"a": 1}, rule_metrics={}, beats=True)
    assert r1["active"] and (await s.active_model("decay"))["version"] == "v1"
    r2 = await tr.register(s, "decay", n=3, model_metrics={}, rule_metrics={}, beats=False)
    assert r2["run_status"] == "fallback_to_rule" and await s.active_model("decay") is None and (await s.latest_model("decay"))["version"] == "v2"
    # outputs, embeddings cache, labels, training data with the owner's correction winning
    await s.replace_outputs("seo_ml_query_clusters", [{"query": "q", "cluster_id": 1, "cluster_label": "q", "model_version": "v1"}])
    await s.replace_outputs("seo_ml_query_clusters", [{"query": "r", "cluster_id": 2, "cluster_label": "r", "model_version": "v2"}])
    async with pool.connection() as c:
        assert [r["query"] for r in await (await c.execute("select query from seo_ml_query_clusters")).fetchall()] == ["r"]
    await s.replace_outputs("seo_ml_decay_signals", [{"page": "/a", "window_start": "2026-01-01", "window_end": "2026-11-08", "decaying": True, "trend_slope": -1.0, "drop_pct": 0.3, "confidence": 0.8, "method_version": "stl-v1", "evidence": {"dates": ["2026-11-08"]}}])
    await s.save_embeddings({"q": [0.1, 0.2]}, "m")
    assert (await s.cached_embeddings(["q", "x"], "m")) == {"q": [pytest.approx(0.1), pytest.approx(0.2)]}
    assert await s.add_label_tasks("intent_check", [("helm vs kustomize", {"haiku": "comparison"})]) == 1
    assert await s.add_label_tasks("intent_check", [("helm vs kustomize", {"haiku": "comparison"})]) == 0
    async with pool.connection() as c:
        await c.execute("""update seo_ml_labels set status = 'changed', label = '{"intent": "informational"}'""")
    assert await s.intent_training("seo-intent-v1") == [("helm vs kustomize", "informational")]
    await s.add_proposal({"model_version": "v1", "weights": {"effort": 1}, "current_weights": {}, "metrics": {}, "n_outcomes": 50})
    await s.add_proposal({"model_version": "v2", "weights": {"effort": 2}, "current_weights": {}, "metrics": {}, "n_outcomes": 51})
    async with pool.connection() as c:
        st = [r["status"] for r in await (await c.execute("select status from seo_ml_weight_proposals order by created_at, model_version")).fetchall()]
    assert sorted(st) == ["proposed", "superseded"]
    await s.record_rag_eval("live", {"recall@3": 0.9})
    assert await s.related_scores("00000000-0000-4000-8000-000000000001") == {}
    assert await s.ga4_pairs() == []


async def test_run_history_writes_steps_logs_and_transcripts(pool) -> None:
    """app/run_history.py on the real tables: rows only for existing runs, open steps closed with the run."""
    import logging

    from app.llm import CallSpec, Usage
    from app.run_history import PgHistorySink, RecordingLlm, RunHistory, install, uninstall
    from app.runs import PgRunStore

    rid = str(uuid.uuid4())
    await PgRunStore(pool).create({"run_id": rid, "flow_name": "new_article_flow", "target_id": rid, "status": "running", "inputs": {}, "triggered_by": "manual"})
    h = RunHistory(PgHistorySink(pool))
    assert await h.sink.available()
    install(h)
    root = logging.getLogger()
    level = root.level
    root.setLevel(logging.INFO)
    try:
        done = await h.step_started(rid, "brief")
        await h.step_finished(rid, done, "brief", "succeeded", None, 0.25)
        await h.step_started(rid, "draft")
        logging.getLogger("seo_agent.crews").info("crew task started: editorial.writer", extra={"event": "crew_task_started", "agent": "writer", "run_id": rid})
        logging.getLogger("seo_agent.news").info("not a flow run", extra={"run_id": str(uuid.uuid4())})

        class Model:
            async def text(self, spec: CallSpec) -> tuple[str, Usage]:
                return "Body.", Usage(model=spec.model, input_tokens=10, output_tokens=5, latency_ms=30)

        spec = CallSpec(model="claude-sonnet-5-5", purpose="crew:editorial", prompt_version="v6", cached_system=["rules"], user="Write.", run_id=rid, agent="writer")
        await RecordingLlm(Model(), h).text(spec)
        await h.run_finished(rid, "failed")
    finally:
        uninstall()
        root.setLevel(level)
    async with pool.connection() as c:
        steps = await (await c.execute("select step, status, error, detail from seo_flow_run_steps where run_id = %s order by seq", (rid,))).fetchall()
        logs = await (await c.execute("select step, event, logger, context from seo_flow_run_logs order by id")).fetchall()
        calls = await (await c.execute("select step, agent, response, input_tokens from seo_flow_run_calls where run_id = %s", (rid,))).fetchall()
    assert [(s["step"], s["status"]) for s in steps] == [("brief", "succeeded"), ("draft", "failed")]
    assert steps[0]["detail"] == {"seconds": 0.25} and steps[1]["error"] == "the run ended during this step"
    assert [(r["step"], r["event"]) for r in logs] == [("draft", "crew_task_started"), ("draft", "llm_call")]  # the news run's line is skipped
    assert logs[1]["context"]["call_id"] is not None
    assert [(r["step"], r["agent"], r["response"], r["input_tokens"]) for r in calls] == [("draft", "writer", "Body.", 10)]


async def test_seo_intel_reads_and_its_record_of_sent_documents(pool) -> None:
    """moks-rag's seo_intel (app/seo_intel.py): the page × query numbers and clusters it is built from, and
    seo_agent_rag_documents, the agent's own record of what it sent (rag-api cannot list a collection)."""
    from app.seo_intel import PgRagDocStore, uploaded_doc
    from app.seo_ml.store import PgMlStore

    async with pool.connection() as c:  # minimal copies of moks-cms/src/db/migrations/0011 and 0019
        await c.execute("create table seo_gsc_daily_totals (date date not null, search_type text not null, clicks bigint not null, impressions bigint not null, ctr double precision not null, position double precision, primary key (date, search_type))")
        await c.execute("create table seo_gsc_query_daily (date date not null, page text not null, query text not null, search_type text not null, device text not null, country text not null, clicks bigint not null, impressions bigint not null, ctr double precision not null, position double precision, primary key (date, page, query, search_type, device, country))")
        await c.execute("create table seo_ml_query_clusters (query text primary key, cluster_id integer not null, cluster_label text not null, model_version text not null)")
        await c.execute("insert into seo_gsc_daily_totals values ('2026-11-25', 'web', 1, 1, 1, 1)")
        page = "https://jithendar.com/blog/renew"
        rows = [
            ("2026-11-25", page, "cert-manager renew", "web", "MOBILE", "ind", 2, 100, 0.02, 4.0),
            ("2026-11-24", page, "cert-manager renew", "web", "DESKTOP", "usa", 1, 300, 0.003, 8.0),
            ("2026-11-24", page, "cert-manager renew", "web", "TABLET", "usa", 0, 50, 0.0, None),
            ("2026-10-01", page, "cert-manager renew", "web", "MOBILE", "ind", 9, 900, 0.01, 1.0),  # outside 28 days
            ("2026-11-25", page, "cert-manager renew", "image", "MOBILE", "ind", 9, 900, 0.01, 1.0),  # not web
        ]
        for r in rows:
            await c.execute("insert into seo_gsc_query_daily values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)", r)
        await c.execute("insert into seo_ml_query_clusters values ('cert-manager renew', 3, 'cert-manager renew', 'v1')")
    ml = PgMlStore(pool)
    (perf,) = await ml.query_performance(28, 100)
    assert (perf["page"], perf["clicks"], perf["impressions"]) == (page, 3.0, 450.0)
    assert perf["position"] == pytest.approx((4.0 * 100 + 8.0 * 300) / 400)  # weighted by impressions, rows without a position left out
    assert await ml.query_clusters() == [{"query": "cert-manager renew", "cluster_id": 3, "cluster_label": "cert-manager renew"}]

    store = PgRagDocStore(pool)
    await store.ensure_schema()
    await store.ensure_schema()  # idempotent at every start
    doc = uploaded_doc("competitor_brief", "Acme guide", "Acme covers renewal.", target_keyword="cert-manager renew")
    await store.save("seo_intel", doc, 2)
    await store.save("seo_intel", doc, 3)  # sent again: one row, updated
    assert await store.hashes("seo_intel", ["competitor_brief"]) == {doc.doc_id: doc.content_hash}
    assert await store.hashes("seo_intel", ["keyword_cluster"]) == {} and await store.hashes("other", ["competitor_brief"]) == {}
    (row,) = await store.list("seo_intel", "competitor_brief")
    assert (row["doc_id"], row["chunks"], row["target_keyword"]) == ("competitor_brief:acme-guide", 3, "cert-manager renew")
    assert await store.list("seo_intel", None) == [row]
    await store.remove("seo_intel", doc.doc_id)
    assert await store.list("seo_intel") == []
