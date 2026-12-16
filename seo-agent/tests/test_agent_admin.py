"""The admin's agents and skills (D-183): one execution row per agent execution (app/agents/executions.py), skill
assignments an admin changes over skill_assignments.yaml (the database wins, owner 2026-12-06), the skill preview and
the skill test run (app/flows/skill_test.py), and the internal API the web app calls for them."""

from __future__ import annotations

import base64
import logging
import uuid
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.agents import executions, run_agent
from app.agents.describe import describe
from app.llm import FakeLlm, MemorySpendStore, UsageLedger
from app.main import create_app, memory_container
from app.runs import CURRENT_RUN_ID, RunError
from app.skill_registry import MemorySkillStore, PgSkillStore, SkillRegistry
from app.skill_registry import registry as registry_mod
from tests.conftest import FakeWebApp, settings
from tests.test_agents_runner import GOOD, PNG, ScriptedVision, deps, vision_input
from tests.test_postgres import pool  # noqa: F401 - the PostgreSQL fixture (skips without a database)
from tests.test_skill_registry import Tree, write_profiles, write_skill

AUTH = {"Authorization": "Bearer " + "t" * 40}
VA = "visual_quality.visual_auditor"
WRITER = "editorial_intelligence.writer"


@pytest.fixture(autouse=True)
def _fresh() -> Any:
    registry_mod.reset()
    executions.install(None)
    yield
    registry_mod.reset()
    executions.install(None)


def fake() -> FakeLlm:
    return FakeLlm(UsageLedger(MemorySpendStore()))


def loaded_for(plan: Any, ref: str) -> set[str]:
    crew, _, agent = ref.partition(".")
    return {d.skill for d in plan.decisions if d.status == "loaded" and registry_mod._binds(d.bind, crew, agent)}


def image_input() -> dict[str, Any]:
    return {"assets": [{"name": "cover", "media_type": "image/png", "data": base64.b64encode(PNG).decode()}]}


# --- execution records -------------------------------------------------------------------------------------------------


async def test_every_agent_execution_is_recorded_completed_or_not() -> None:
    store = executions.install(executions.MemoryExecutionStore())
    token = CURRENT_RUN_ID.set(str(uuid.uuid4()))
    try:
        ok = await run_agent("visual_auditor", vision_input(), deps(ScriptedVision((0, GOOD)))[0])
        bad = await run_agent("visual_auditor", vision_input(), deps(ScriptedVision((5, GOOD), (5, GOOD)))[0], timeout_s=1)
    finally:
        CURRENT_RUN_ID.reset(token)
    assert ok.ok and not bad.ok
    rows = store.rows
    assert [r["status"] for r in rows] == ["completed", "failed"]
    done, failed = rows
    assert done["execution_id"] == ok.metadata.execution_id and done["agent_ref"] == VA and done["crew"] == "visual_quality"
    assert done["error_code"] is None and done["error_message"] is None and done["skills"] == ["image-seo@1.0.0", "technical-diagram-review@1.1.0"]
    assert done["llm_calls"] == 1 and done["total_tokens"] > 0 and done["started_at"] and done["finished_at"] and done["run_id"]
    assert failed["error_code"] == bad.error.code == "timeout" and failed["attempts"] == 2 and failed["error_message"] and len(failed["error_message"]) <= executions.MAX_MESSAGE


async def test_a_failing_or_slow_record_never_fails_the_execution(caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    executions.install(executions.MemoryExecutionStore(fail=RuntimeError("db down")))
    with caplog.at_level(logging.WARNING, logger="seo_agent.agents"):
        r = await run_agent("visual_auditor", vision_input(), deps(ScriptedVision((0, GOOD)))[0])
    assert r.ok and any(getattr(x, "event", None) == "agent_execution_not_recorded" for x in caplog.records)

    class Slow:
        async def record(self, row: dict[str, Any]) -> None:
            import asyncio

            await asyncio.sleep(10)

    monkeypatch.setattr(executions, "RECORD_TIMEOUT_S", 0.05)
    executions.install(Slow())
    r = await run_agent("visual_auditor", vision_input(), deps(ScriptedVision((0, GOOD)))[0])
    assert r.ok


def test_a_row_holds_no_prompt_or_output_and_a_completed_row_no_error() -> None:
    meta = {"execution_id": "e", "crew": "c", "agent": "a", "agent_ref": "c.a", "status": "completed", "started_at": "2026-12-06T00:00:00+00:00"}
    row = executions.row_of(meta, "timeout", "x")
    assert row["error_code"] is None and row["error_message"] is None and row["finished_at"] == meta["started_at"]
    assert set(row) == {
        "execution_id", "run_id", "crew", "agent", "agent_ref", "prompt_version", "mode", "status", "error_code", "error_message", "attempts",
        "model_alias", "models", "llm_calls", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "total_tokens",
        "cost_usd", "tool_calls", "skills", "trace_id", "started_at", "finished_at", "duration_ms",
    }  # fmt: skip
    long = executions.row_of({**meta, "status": "failed"}, "internal", "word\n" * 400)
    assert long["error_message"] and len(long["error_message"]) == executions.MAX_MESSAGE and "\n" not in long["error_message"]


# --- assignment overrides ----------------------------------------------------------------------------------------------


async def test_an_admin_assignment_wins_over_the_yaml_for_that_agent_only() -> None:
    reg = registry_mod.install(MemorySkillStore())
    before = await reg.plan()
    assert "fact-checking" not in loaded_for(before, VA)
    view = await reg.set_assignment("fact-checking", VA, True, "owner", "try it")
    assert [(s["name"], s["source"]) for s in view["skills"]] == [("image-seo", "git"), ("technical-diagram-review", "git"), ("fact-checking", "override")]
    after = await reg.plan()
    assert loaded_for(after, VA) == {"image-seo", "technical-diagram-review", "fact-checking"}
    assert loaded_for(after, "editorial_intelligence.researcher") == loaded_for(before, "editorial_intelligence.researcher")
    # Taking a YAML skill away; then giving it back is the YAML again, so no override is left.
    await reg.set_assignment("seo-content-optimization", "editorial_intelligence.strategist", False, "owner")
    assert "seo-content-optimization" not in loaded_for(await reg.plan(), "editorial_intelligence.strategist")
    await reg.set_assignment("seo-content-optimization", "editorial_intelligence.strategist", True, "owner")
    assert set(await reg.store.assignments()) == {("fact-checking", VA)}
    actions = [(a["action"], a["skill"], a["detail"].get("agent")) for a in await reg.audit()]
    assert ("assigned", "fact-checking", VA) in actions and ("unassigned", "seo-content-optimization", "editorial_intelligence.strategist") in actions


async def test_reset_to_git_default_drops_the_override_and_is_audited() -> None:
    reg = registry_mod.install(MemorySkillStore())
    await reg.set_assignment("image-seo", WRITER, False, "owner", "too long")
    assert "image-seo" not in loaded_for(await reg.plan(), WRITER)
    view = await reg.reset_assignment("image-seo", WRITER, "owner", "back")
    assert "image-seo" in [s["name"] for s in view["skills"]] and view["removed"] == []
    assert "image-seo" in loaded_for(await reg.plan(), WRITER)
    assert (await reg.audit())[0]["action"] == "assignment_reset"
    n = len(await reg.audit())
    await reg.reset_assignment("image-seo", WRITER, "owner")  # nothing to reset: nothing written
    assert len(await reg.audit()) == n


async def test_assignments_keep_dependencies_and_per_agent_limits() -> None:
    reg = registry_mod.install(MemorySkillStore())
    with pytest.raises(registry_mod.AssignmentError, match="requires fact-checking"):
        await reg.set_assignment("content-quality-review", VA, True, "owner")
    with pytest.raises(registry_mod.AssignmentError, match="technical-diagram-review requires image-seo"):
        await reg.set_assignment("image-seo", VA, False, "owner")
    # The writer already has six skills (D-346): a seventh is refused.
    with pytest.raises(registry_mod.AssignmentError, match="at most 6"):
        await reg.set_assignment("content-research", WRITER, True, "owner")
    with pytest.raises(registry_mod.AssignmentError, match="unknown agent"):
        await reg.set_assignment("fact-checking", "editorial_intelligence.ghost", True, "owner")
    with pytest.raises(registry_mod.UnknownSkill):
        await reg.set_assignment("ghost", VA, True, "owner")
    with pytest.raises(ValueError, match="actor"):
        await reg.set_assignment("fact-checking", VA, True, " ")


async def test_a_crew_wildcard_is_spelled_out_when_one_of_its_agents_is_changed(tmp_path: Path) -> None:
    t = Tree(tmp_path)
    write_skill(t.root, "research-basics", kinds="research")
    write_skill(t.root, "seo-basics", kinds="seo")
    write_profiles(t.assign, {"everyone": {"title": "Everyone", "bind": ["editorial_intelligence.*"], "skills": ["research-basics"]}})
    t.lock_now()
    reg = t.registry()
    await reg.set_assignment("research-basics", WRITER, False, "owner")
    await reg.set_assignment("seo-basics", "editorial_intelligence.researcher", True, "owner")
    plan = await reg.plan()
    assert loaded_for(plan, WRITER) == set()
    assert loaded_for(plan, "editorial_intelligence.researcher") == {"research-basics", "seo-basics"}
    assert loaded_for(plan, "editorial_intelligence.strategist") == {"research-basics"}
    assert loaded_for(plan, VA) == set()


async def test_unreadable_overrides_leave_registry_skills_out_until_known(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    store = MemorySkillStore()
    reg = registry_mod.install(store)

    async def broken() -> Any:
        raise RuntimeError("db down")

    monkeypatch.setattr(store, "assignments", broken)
    with caplog.at_level(logging.WARNING, logger="seo_agent.skills"):
        plan = await reg.plan()
    assert plan.skills == [] and {d.reason for d in plan.decisions} == {"assignment overrides unavailable"}
    monkeypatch.undo()
    await reg.set_assignment("fact-checking", VA, True, "owner")
    assert "fact-checking" in loaded_for(await reg.plan(), VA)
    monkeypatch.setattr(store, "assignments", broken)
    assert "fact-checking" in loaded_for(await reg.plan(), VA)  # the last known overrides
    with pytest.raises(RuntimeError):  # a change needs the real state, never the cached one
        await reg.set_assignment("fact-checking", VA, False, "owner")


async def test_the_preview_says_whether_and_why_without_a_model_call() -> None:
    reg = registry_mod.install(MemorySkillStore())
    p = await reg.preview("image-seo", VA)
    assert p["assigned"] and p["decision"] == {"status": "loaded", "reason": None} and p["block"].startswith('<skill name="image-seo">')
    assert p["chars"] > 0 and p["agent_skills"]["agent"] == VA and p["rule"]
    await reg.set_active("image-seo", False, "owner", "pause")
    p = await reg.preview("image-seo", VA)
    assert p["decision"]["status"] == "skipped" and "deactivated by owner" in p["decision"]["reason"]
    p = await reg.preview("fact-checking", VA)
    assert not p["assigned"] and p["decision"]["status"] == "not_assigned"


ADMIN_SKILL = {"name": "kubernetes-upgrades", "description": "How to write about upgrades.", "instructions": "- Name the version skew rules.", "agents": ["editorial.writer"], "tags": [], "version": 3, "enabled": True}


async def test_the_preview_of_an_admin_skill_uses_the_registry_preview_shape_kan_183() -> None:
    """KAN-183 (D-393): one preview for both kinds of skill. An admin skill (or a stored version of it) is read as a run
    reads it and matched to the agent as a run matches it, successor refs included."""
    reg = registry_mod.install(MemorySkillStore())
    p = await reg.preview_admin(ADMIN_SKILL, WRITER)  # editorial.writer's successor (crews/skills.py SUCCESSORS)
    assert p["source"] == "admin" and p["version"] == 3 and p["assigned"] is True
    assert p["decision"] == {"status": "loaded", "reason": None}
    assert p["block"] == '<skill name="kubernetes-upgrades">\n- Name the version skew rules.\n</skill>' and p["rule"]
    assert len(p["sha256"]) == 64 and p["agent_skills"]["agent"] == WRITER
    tagged = await reg.preview_admin({**ADMIN_SKILL, "tags": ["intent:how-to"]}, WRITER)
    assert tagged["decision"]["status"] == "conditional" and "intent:how-to" in tagged["decision"]["reason"]
    off = await reg.preview_admin({**ADMIN_SKILL, "enabled": False}, WRITER)
    assert off["decision"] == {"status": "skipped", "reason": "the skill is disabled"}
    other = await reg.preview_admin(ADMIN_SKILL, VA)
    assert other["assigned"] is False and other["decision"]["status"] == "not_assigned"
    shadowed = await reg.preview_admin({**ADMIN_SKILL, "name": "image-seo"}, WRITER)  # a registry skill's name wins
    assert shadowed["decision"]["status"] == "skipped" and "registry skill" in shadowed["decision"]["reason"]
    with pytest.raises(ValueError):
        await reg.preview_admin({**ADMIN_SKILL, "instructions": "<skill>x</skill>"}, WRITER)
    with pytest.raises(ValueError):
        await reg.preview_admin(ADMIN_SKILL, "no-dot")


async def test_the_next_run_uses_a_rolled_back_admin_skill_and_records_its_version_kan_183() -> None:
    """A rollback in the web app is a new version with the earlier text. Runs read the enabled skills at their start, so
    a run going on keeps what it loaded, and the next run gets the rolled-back text and records name@v<new> with the
    sha256 the web app stored for that version (seo_agent_skill_versions.sha256)."""
    import hashlib

    reg = registry_mod.install(MemorySkillStore())
    web = FakeWebApp()
    web.skills = [{**ADMIN_SKILL, "version": 2, "instructions": "- a bad edit."}]
    before = await reg.skills_for_run(web)
    web.skills = [{**ADMIN_SKILL, "version": 3}]  # rolled back to version 1's text, as version 3
    after = await reg.skills_for_run(web)
    old = next(s for s in before.skills if s.name == ADMIN_SKILL["name"])
    new = next(s for s in after.skills if s.name == ADMIN_SKILL["name"])
    assert (old.ref, old.instructions) == ("kubernetes-upgrades@v2", "- a bad edit.")  # the run in progress keeps its copy
    assert (new.ref, new.instructions) == ("kubernetes-upgrades@v3", ADMIN_SKILL["instructions"])
    rows = reg.rows(after.plan, run_id="r1", crew="editorial_intelligence", run_status="succeeded", built=[("editorial_intelligence", "writer")], used={"writer": [new.ref]}, skills=after.skills)
    row = next(r for r in rows if r.skill == ADMIN_SKILL["name"])
    assert (row.version, row.sha256) == ("3", hashlib.sha256(ADMIN_SKILL["instructions"].encode()).hexdigest())


def test_the_admin_skill_preview_endpoint_kan_183() -> None:
    app = create_app(memory_container(settings(), llm=fake(), web=FakeWebApp()))
    with TestClient(app) as client:
        h = AUTH
        r = client.post("/skills/admin/preview", json={"agent": WRITER, "skill": ADMIN_SKILL}, headers=h)
        assert r.status_code == 200 and r.json()["decision"]["status"] == "loaded"
        assert client.post("/skills/admin/preview", json={"agent": WRITER}, headers=h).status_code == 422
        assert client.post("/skills/admin/preview", json={"agent": WRITER, "skill": {**ADMIN_SKILL, "agents": []}}, headers=h).status_code == 422
        assert client.post("/skills/admin/preview", json={"agent": WRITER, "skill": ADMIN_SKILL}).status_code == 401


async def test_the_overview_lists_each_skills_agents_and_where_they_come_from() -> None:
    reg = registry_mod.install(MemorySkillStore())
    await reg.set_assignment("fact-checking", VA, True, "owner")
    await reg.set_assignment("image-seo", WRITER, False, "owner")
    o = await reg.overview()
    assert o["assignments_available"] is True and VA in [x["agent"] for x in o["agents"]]
    fc = next(s for s in o["skills"] if s["name"] == "fact-checking")
    assert {"ref": VA, "source": "override", "assigned": True} in fc["agents"]
    img = next(s for s in o["skills"] if s["name"] == "image-seo")
    assert {"ref": WRITER, "source": "override", "assigned": False} in img["agents"]


# --- skill test runs ---------------------------------------------------------------------------------------------------


async def test_a_skill_test_runs_one_agent_with_the_skill_for_that_run_only() -> None:
    llm = fake()
    c = memory_container(settings(), llm=llm, web=FakeWebApp(), history=True)
    reg = registry_mod.runtime()
    await reg.set_active("fact-checking", False, "owner", "paused while it is rewritten")
    llm.queue("crew", GOOD)
    r = await c.runner.kickoff("skill_test_flow", {"skill": "fact-checking", "agent": VA, "input": image_input(), "note": "does it help?"}, triggered_by="manual", actor="admin@example.com")
    run = await c.runner.wait(r["run_id"], 30)
    assert run["status"] == "succeeded", run.get("error")
    st = run["state_json"]
    assert st["outcome"] == "done" and st["loaded"] is True and st["result"]["status"] == "completed"
    assert st["preview"]["assigned"] is False and st["preview"]["decision"]["status"] == "not_assigned"
    assert "fact-checking@1.1.0" in st["result"]["metadata"]["skills"] and st["result"]["output"]["audits"][0]["name"] == "cover"
    assert '<skill name="fact-checking">' in "\n".join(llm.calls[-1].cached_system)
    # Nothing saved: no assignment, the skill still deactivated, and the next ordinary run does not get it.
    assert await reg.store.assignments() == {} and (await reg.store.states())["fact-checking"].active is False
    assert "fact-checking" not in loaded_for(await reg.plan(), VA)
    rows = [x for x in executions.runtime().rows if x["run_id"] == r["run_id"]]
    assert len(rows) == 1 and rows[0]["agent_ref"] == VA and rows[0]["status"] == "completed"
    skill_rows = await reg.executions(run_id=r["run_id"])
    assert ("fact-checking", "loaded") in {(x["skill"], x["status"]) for x in skill_rows}


async def test_a_skill_test_refuses_other_triggers_a_bad_input_and_unknown_names() -> None:
    c = memory_container(settings(), llm=fake(), web=FakeWebApp())
    base = {"skill": "fact-checking", "agent": VA, "input": image_input()}
    for trigger in ("mcp", "cron", "flow", "approval"):
        with pytest.raises(RunError) as e:
            await c.runner.kickoff("skill_test_flow", base, triggered_by=trigger)
        assert e.value.status in (400, 403), trigger
    for bad in ({**base, "input": {"assets": []}}, {**base, "agent": "visual_quality.ghost"}, {**base, "skill": "Not A Name"}, {**base, "code": "print(1)"}):
        with pytest.raises(RunError) as e:
            await c.runner.kickoff("skill_test_flow", bad, triggered_by="manual")
        assert e.value.status == 422, bad
    r = await c.runner.kickoff("skill_test_flow", {**base, "skill": "ghost-skill"}, triggered_by="manual")
    run = await c.runner.wait(r["run_id"], 30)
    assert run["status"] == "failed" and "cannot test ghost-skill" in run["error"]


async def test_one_skill_test_per_skill_at_a_time() -> None:
    c = memory_container(settings(), llm=fake(), web=FakeWebApp())
    first = await c.runner.kickoff("skill_test_flow", {"skill": "image-seo", "agent": VA, "input": image_input()}, triggered_by="manual")
    again = await c.runner.kickoff("skill_test_flow", {"skill": "image-seo", "agent": VA, "input": image_input()}, triggered_by="manual")
    assert again["existing"] and again["run_id"] == first["run_id"]
    other = await c.runner.kickoff("skill_test_flow", {"skill": "fact-checking", "agent": VA, "input": image_input()}, triggered_by="manual")
    assert not other["existing"]  # another skill's test runs alongside
    for r in (first, other):
        await c.runner.cancel(r["run_id"])


# --- the internal API --------------------------------------------------------------------------------------------------


def test_the_agents_and_assignment_api() -> None:
    c = memory_container(settings(), llm=fake(), web=FakeWebApp())
    with TestClient(create_app(c)) as client:
        assert client.get("/agents").status_code == 401
        assert client.post("/skills/registry/fact-checking/assign", json={"actor": "o", "agent": VA}).status_code == 401
        a = client.get("/agents", headers=AUTH).json()
        assert [x["key"] for x in a["crews"]] == ["editorial_intelligence", "visual_quality", "performance_intelligence"]
        assert len(a["agents"]) == 7 and a["skills_available"] is True
        va = next(x for x in a["agents"] if x["ref"] == VA)
        assert va["mode"] == "vision" and va["tier"] == "cms-vision" and va["tools"] == [] and va["input_schema"]["title"] == "VisualAuditInput"
        assert va["skills"]["git"] == ["image-seo", "technical-diagram-review"] and va["model_alias"] and va["alias_source"]
        assert va["timeout_s"] > 0 and va["retries"] >= 0 and va["responsibilities"]

        r = client.post("/skills/registry/fact-checking/assign", json={"actor": "owner", "agent": VA, "reason": "try"}, headers=AUTH)
        assert r.status_code == 200 and ("fact-checking", "override") in {(s["name"], s["source"]) for s in r.json()["skills"]}
        assert client.post("/skills/registry/fact-checking/assign", json={"agent": VA}, headers=AUTH).status_code == 422
        assert client.post("/skills/registry/fact-checking/assign", json={"actor": "o", "agent": "x.y"}, headers=AUTH).status_code == 422
        assert client.post("/skills/registry/ghost/assign", json={"actor": "o", "agent": VA}, headers=AUTH).status_code == 404
        r = client.post("/skills/registry/image-seo/unassign", json={"actor": "o", "agent": VA}, headers=AUTH)
        assert r.status_code == 422 and "requires image-seo" in r.json()["error"]
        r = client.post(f"/skills/registry/fact-checking/assignments/{VA}/reset", json={"actor": "owner"}, headers=AUTH)
        assert r.status_code == 200 and "fact-checking" not in [s["name"] for s in r.json()["skills"]]
        assert client.post(f"/skills/registry/fact-checking/assignments/{VA}/reset", json={}, headers=AUTH).status_code == 422
        p = client.post("/skills/registry/image-seo/preview", json={"agent": VA}, headers=AUTH).json()
        assert p["assigned"] and p["decision"]["status"] == "loaded"
        assert client.post("/skills/registry/image-seo/edit", json={"actor": "o", "text": "new"}, headers=AUTH).status_code == 404
        audit = [x["action"] for x in client.get("/skills/registry/audit", params={"skill": "fact-checking"}, headers=AUTH).json()["items"]]
        assert audit[:2] == ["assignment_reset", "assigned"]


async def test_describe_without_a_registry_still_lists_the_agents() -> None:
    d = await describe(settings())
    assert len(d["agents"]) == 7 and d["skills_available"] is False and "skills" not in d["agents"][0]


async def test_an_agents_alias_and_where_it_comes_from() -> None:
    d = await describe(settings(crew_models={WRITER: "my-writer"}, agent_model_fast="cms-fast-x"))
    by = {a["ref"]: a for a in d["agents"]}
    assert by[WRITER]["model_alias"] == "my-writer" and by[WRITER]["alias_source"] == "SEO_CREW_MODELS"
    fast = next(a for a in d["agents"] if a["tier"] == "cms-fast")
    assert fast["model_alias"] == "cms-fast-x" and fast["alias_source"] == "CMS_MODEL_FAST"


# --- PostgreSQL --------------------------------------------------------------------------------------------------------


@pytest.mark.postgres
async def test_the_postgres_execution_store_waits_for_migration_0080(pool, caplog: pytest.LogCaptureFixture) -> None:  # noqa: F811
    from tests.moks_cms import www

    meta = {"execution_id": str(uuid.uuid4()), "run_id": "not-a-uuid", "crew": "visual_quality", "agent": "visual_auditor", "agent_ref": VA, "status": "failed", "started_at": "2026-12-06T00:00:00+00:00", "skills": ["image-seo@1.0.0"], "models": ["m"]}
    before = executions.PgExecutionStore(pool)
    with caplog.at_level(logging.WARNING, logger="seo_agent.agents"):
        await before.record(executions.row_of(meta, "timeout", "slow"))
        await before.record(executions.row_of(meta, "timeout", "slow"))
    assert sum(1 for r in caplog.records if getattr(r, "event", None) == "agent_executions_table_missing") == 1
    async with pool.connection() as c:
        await c.execute("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())")
        for stmt in www("src/db/migrations/0080_agent_executions.sql").read_text().split("--> statement-breakpoint"):
            if stmt.strip():
                await c.execute(stmt)
    store = executions.PgExecutionStore(pool)
    await store.record(executions.row_of(meta, "timeout", "slow"))
    await store.record(executions.row_of(meta, "timeout", "again"))  # the same execution: kept once
    rid = str(uuid.uuid4())
    await store.record(executions.row_of({**meta, "execution_id": str(uuid.uuid4()), "run_id": rid, "status": "completed"}))
    async with pool.connection() as c:
        rows = await (await c.execute("select * from seo_agent_executions order by status")).fetchall()
    assert [r["status"] for r in rows] == ["completed", "failed"]
    done, failed = rows
    assert str(done["run_id"]) == rid and done["error_code"] is None
    assert failed["run_id"] is None and failed["error_code"] == "timeout" and failed["error_message"] == "slow" and failed["skills"] == ["image-seo@1.0.0"]
    # Rollback, as docs/seo/DECISIONS.md D-183 describes it.
    async with pool.connection() as c:
        for stmt in www("src/db/rollback/0080_agent_executions.down.sql").read_text().split("--> statement-breakpoint"):
            if stmt.strip():
                await c.execute(stmt)
        gone = await (await c.execute("select to_regclass('seo_agent_executions') is null as gone")).fetchone()
        await c.execute("drop table schema_migrations")
    assert gone["gone"]


@pytest.mark.postgres
async def test_the_postgres_assignment_store(pool) -> None:  # noqa: F811
    store = PgSkillStore(pool, ttl_s=0)
    await store.ensure_schema()
    reg = SkillRegistry(store=store)
    await reg.set_assignment("fact-checking", VA, True, "owner", "try")
    await reg.set_assignment("image-seo", WRITER, False, "owner")
    got = await store.assignments()
    assert set(got) == {("fact-checking", VA), ("image-seo", WRITER)} and got[("fact-checking", VA)].updated_by == "owner" and got[("fact-checking", VA)].updated_at
    assert got[("image-seo", WRITER)].assigned is False
    assert "fact-checking" in loaded_for(await reg.plan(), VA) and "image-seo" not in loaded_for(await reg.plan(), WRITER)
    await reg.reset_assignment("image-seo", WRITER, "owner", "back")
    assert set(await store.assignments()) == {("fact-checking", VA)}
    assert not await store.clear_assignment("image-seo", WRITER, "owner", None, None)
    audit = await reg.audit()
    assert [a["action"] for a in audit[:3]] == ["assignment_reset", "unassigned", "assigned"] and audit[0]["detail"]["agent"] == WRITER


def test_the_web_apps_fixtures_have_the_shapes_this_service_serves() -> None:
    """moks-cms tests its Agents and Skills pages against copies of GET /agents and GET /skills/registry
    (tests/fixtures/seo-agent/agents.json, skill-registry.json). Their keys must be the ones served here; refresh the
    copies when this fails."""
    import json

    from tests.moks_cms import www

    c = memory_container(settings(), llm=fake(), web=FakeWebApp())
    with TestClient(create_app(c)) as client:
        agents = client.get("/agents", headers=AUTH).json()
        reg = client.get("/skills/registry", headers=AUTH).json()
    fa = json.loads(www("tests/fixtures/seo-agent/agents.json").read_text())
    fr = json.loads(www("tests/fixtures/seo-agent/skill-registry.json").read_text())
    assert set(fa) == set(agents) and set(fa["crews"][0]) == set(agents["crews"][0]) and set(fa["agents"][0]) == set(agents["agents"][0])
    assert set(fa["agents"][0]["skills"]) == set(agents["agents"][0]["skills"])
    assert [a["ref"] for a in fa["agents"]] == [a["ref"] for a in agents["agents"]]
    assert set(fr) == set(reg) and set(fr["skills"][0]) == set(reg["skills"][0]) and set(fr["agents"][0]) == set(reg["agents"][0])
    assert {s["name"] for s in fr["skills"]} == {s["name"] for s in reg["skills"]}
