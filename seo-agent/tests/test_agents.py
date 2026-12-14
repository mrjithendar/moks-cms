"""Phase 3 specialized agents: the catalogue (crews, agents, tools, tiers), alias resolution, building each agent as a
real CrewAI agent, the input/output schemas and the deterministic post-processing."""

from __future__ import annotations

import asyncio
import inspect
import json
import re
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from app.agents import AGENTS, CREWS, ModelAlias, UnknownAgent, crew_agents, get_agent, resolve_alias, tier_alias
from app.agents import aliases as aliases_mod
from app.agents import catalogue as catalogue_mod
from app.agents import schemas as s
from app.agents.catalogue import Seen, shape
from app.agents.runner import agent_def, agent_retries, agent_timeout, task_text
from app.config import load_settings
from app.crews.common import CrewRun, build_agents
from app.index import MemoryRetriever
from app.llm import FakeLlm, MemorySpendStore, UsageLedger
from app.tools import ALLOWED_TOOLS, ToolContext
from tests.conftest import FakeWebApp, settings

REF = re.compile(r"[a-z_]+\.[a-z_]+")  # the SEO_CREW_MODELS / skills key format


# --- crews and agents -------------------------------------------------------------------------------------------------


def test_three_logical_crews_with_their_agents() -> None:
    assert {k: (c.name, c.agents) for k, c in CREWS.items()} == {
        "editorial_intelligence": ("Editorial Intelligence Crew", ("researcher", "strategist", "writer", "seo_strategist", "quality_reviewer")),
        "visual_quality": ("Visual Quality Crew", ("visual_auditor",)),
        "performance_intelligence": ("Performance Intelligence Crew", ("performance_analyst",)),
    }
    names = {a.key: a.name for a in AGENTS.values()}
    assert names == {
        "researcher": "Editorial Researcher",
        "strategist": "Editorial Strategist",
        "writer": "Content Writer",
        "seo_strategist": "SEO Strategist",
        "quality_reviewer": "Editorial Quality Reviewer",
        "visual_auditor": "Visual Auditor",
        "performance_analyst": "Content Performance Analyst",
    }
    # Every agent belongs to exactly one crew; a crew is a grouping of agents, not something run as a whole.
    members = [k for c in CREWS.values() for k in c.agents]
    assert sorted(members) == sorted(AGENTS) and len(members) == len(set(members))
    assert [a.key for a in crew_agents("visual_quality")] == ["visual_auditor"]
    # New crew keys: skills written for the older crews ("editorial.writer") never reach these agents.
    assert not {"editorial", "visual", "planning", "topic_validation"} & set(CREWS)


@pytest.mark.parametrize("key", sorted(AGENTS))
def test_every_agent_is_fully_defined(key: str) -> None:
    a = AGENTS[key]
    assert a.role and a.goal and len(a.backstory) > 80 and len(a.responsibilities) >= 3
    assert REF.fullmatch(a.ref) and a.ref == f"{a.crew}.{a.key}"
    assert isinstance(a.tier, ModelAlias)
    assert set(a.tools) <= ALLOWED_TOOLS  # read-only allowlisted tools only
    assert issubclass(a.input_model, BaseModel) and issubclass(a.output_model, BaseModel)
    assert a.output_model.model_validate({}) is not None  # every output field has a default: a partial answer parses
    assert a.instructions and a.expected_output
    if a.mode == "vision":
        assert a.tools == () and a.tier is ModelAlias.VISION
    system = a.system_prompt()
    assert a.role in system and all(r in system for r in a.responsibilities)


def test_tiers_and_tools_per_agent() -> None:
    assert {k: a.tier.value for k, a in AGENTS.items()} == {
        "researcher": "cms-primary",
        "strategist": "cms-primary",
        "writer": "cms-primary",
        "seo_strategist": "cms-fast",
        "quality_reviewer": "cms-primary",
        "visual_auditor": "cms-vision",
        "performance_analyst": "cms-fast",
    }
    assert "fetch_allowlisted_docs" in AGENTS["researcher"].tools and "style_guide" in AGENTS["writer"].tools
    assert AGENTS["performance_analyst"].tools == ("gsc_queries_for_page", "read_article")


def test_an_agent_outside_the_allowlist_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    bad = catalogue_mod.AgentSpec(**{**AGENTS["writer"].__dict__, "tools": ("shell",)})
    monkeypatch.setattr(catalogue_mod, "_AGENTS", (bad,))
    with pytest.raises(ValueError, match="outside the allowlist"):
        catalogue_mod.check_catalogue()


def test_get_agent_by_key_or_ref() -> None:
    assert get_agent("strategist") is get_agent("editorial_intelligence.strategist") is AGENTS["strategist"]
    with pytest.raises(UnknownAgent):
        get_agent("visual_quality.strategist")
    with pytest.raises(UnknownAgent):
        get_agent("nobody")


# --- model aliases ----------------------------------------------------------------------------------------------------


def test_no_provider_or_model_name_is_configured_in_code() -> None:
    """Agents name a LiteLLM tier; the provider and model behind it are set in LiteLLM."""
    providers = re.compile(r"\b(claude|anthropic|openai|gpt-|gemini|bedrock|mistral|ollama|sonnet|haiku|opus)\b", re.I)
    for mod in (catalogue_mod, aliases_mod):
        assert not providers.search(inspect.getsource(mod)), mod.__name__
    st = settings()
    assert (st.agent_model_primary, st.agent_model_fast, st.agent_model_vision) == ("", "", "")  # empty: the service's aliases


def test_alias_resolution_order() -> None:
    st = settings()
    a = AGENTS["strategist"]
    # By default a tier is one of the service's aliases (owner, 2026-12-06): nothing new to add in LiteLLM.
    assert resolve_alias(a.ref, a.tier, st) == st.llm_model
    assert tier_alias(ModelAlias.FAST, st) == st.llm_model_fast and tier_alias(ModelAlias.VISION, st) == st.llm_model
    assert tier_alias(ModelAlias.FAST, settings(llm_model_fast="cms-quick")) == "cms-quick"
    assert resolve_alias(a.ref, a.tier, settings(agent_model_primary="cms-primary-eu")) == "cms-primary-eu"
    assert resolve_alias(a.ref, a.tier, settings(crew_models={a.ref: "cms-strategist"})) == "cms-strategist"
    assert resolve_alias(a.ref, a.tier, settings(crew_models={a.ref: "cms-strategist"}), "cms-once") == "cms-once"
    assert tier_alias(ModelAlias.VISION, settings(agent_model_vision="cms-eyes")) == "cms-eyes"
    assert tier_alias(ModelAlias.FAST, settings(llm_model_fast="")) == "cms-fast"  # last resort: the tier's own name


def test_settings_from_the_environment() -> None:
    st = load_settings(
        {
            "CMS_MODEL_PRIMARY": "cms-primary-v2",
            "CMS_MODEL_FAST": "bad alias with spaces",
            "SEO_CREW_MODELS": json.dumps({"visual_quality.visual_auditor": "cms-vision-hq"}),
            "CMS_AGENT_TIMEOUTS": json.dumps({"editorial_intelligence.writer": 900, "bad-key": 5, "visual_quality.visual_auditor": "60"}),
            "CMS_AGENT_RETRIES": json.dumps({"editorial_intelligence.writer": 2, "visual_quality.visual_auditor": 9}),
            "LANGFUSE_HOST": "https://langfuse.example.com/",
            "LANGFUSE_PUBLIC_KEY": "pk-lf-1",
            "LANGFUSE_SECRET_KEY": "sk-lf-1",
        }
    )
    assert (st.agent_model_primary, st.agent_model_fast, st.agent_model_vision) == ("cms-primary-v2", "", "")
    assert tier_alias(ModelAlias.FAST, st) == st.llm_model_fast
    assert resolve_alias("visual_quality.visual_auditor", ModelAlias.VISION, st) == "cms-vision-hq"
    assert st.agent_timeouts == {"editorial_intelligence.writer": 900}
    assert st.agent_retries == {"editorial_intelligence.writer": 2}  # 9 is out of range (0–5)
    assert agent_timeout(AGENTS["writer"], st) == 900 and agent_timeout(AGENTS["strategist"], st) == st.crew_timeout_s
    assert agent_retries(AGENTS["writer"], st) == 2 and agent_retries(AGENTS["strategist"], st) == 1
    assert st.langfuse_host == "https://langfuse.example.com" and "sk-lf-1" not in repr(st)


# --- construction as CrewAI agents ------------------------------------------------------------------------------------


@pytest.mark.parametrize("key", sorted(k for k, a in AGENTS.items() if a.mode == "crew"))
async def test_each_crew_agent_builds_as_a_real_crewai_agent(key: str) -> None:
    spec, st = AGENTS[key], settings()
    alias = resolve_alias(spec.ref, spec.tier, st)
    llm = FakeLlm(UsageLedger(MemorySpendStore()))
    run = CrewRun(max_tokens=st.crew_max_tokens_per_run, crew=spec.crew)
    ctx = ToolContext(FakeWebApp(), MemoryRetriever(), st.docs_allowlist)
    built = build_agents([agent_def(spec, st, alias)], st, llm, asyncio.get_running_loop(), run, ctx, draft_id=None, purpose="crew", prompt_version=spec.prompt_version, crew=spec.crew)
    agent = built[spec.key]
    assert agent.role == spec.role and agent.goal == spec.goal
    assert all(r in agent.backstory for r in spec.responsibilities) and "untrusted" in agent.backstory
    assert agent.llm.model == alias and agent.llm._agent == spec.key
    assert [t.name for t in agent.tools] == list(spec.tools)
    assert agent.allow_delegation is False and agent.allow_code_execution is False
    assert agent.llm.max_tokens == (spec.max_tokens or (16_000 if spec.long_output else 4096))


def test_quality_reviewer_gets_the_long_output_cap() -> None:
    # D-253: a long draft's review was cut off at 8,192 tokens and every check came back "unverified".
    spec = AGENTS["quality_reviewer"]
    assert spec.long_output and spec.max_tokens is None
    assert agent_def(spec, settings(), "cms-primary").max_tokens == 16_000


def test_the_task_shows_the_output_shape_and_the_input_as_data() -> None:
    inp = s.StrategistInput(topics=[s.TopicCandidate(id="t1", title="Gateway API migration")])
    text = task_text(AGENTS["strategist"], inp)
    assert '"verdict": "valid | invalid | held"' in text and '<data name="input">' in text and "Gateway API migration" in text
    contract = shape(s.VisualAuditOutput)
    assert contract["audits"][0]["verdict"] == "pass | fix | fail" and contract["audits"][0]["alt_text_ok"] is False
    # A vision agent's images go to the model as images, never as base64 text in the task.
    v = s.VisualAuditInput(assets=[s.VisualAsset(name="cover", media_type="image/png", data=b"\x89PNG-bytes")])
    assert "data" not in json.dumps(json.loads(task_text(AGENTS["visual_auditor"], v).split('<data name="input">\n', 1)[1].rsplit("\n</data>", 1)[0])["assets"][0])


# --- schemas ----------------------------------------------------------------------------------------------------------


def test_outputs_are_lenient_and_clamped() -> None:
    d = s.TopicDecision.model_validate({"topic_id": "t1", "verdict": "Maybe", "score": 1.7, "confidence": "high", "scores": {"relevance": -2, "freshness": "0.4", "originality": float("nan")}, "unknown": 1})
    assert d.verdict == "held" and d.score == 1.0 and d.confidence is None
    assert (d.scores.relevance, d.scores.freshness, d.scores.originality) == (0.0, 0.4, None)
    assert s.TopicDecision.model_validate({"verdict": "VALID"}).verdict == "valid"
    assert s.StrategistOutput.model_validate({"decisions": [{"topic_id": "a"}]}).decisions[0].verdict == "held"
    assert s.QualityReviewOutput.model_validate({"verdict": "ship it", "issues": [{"severity": "critical"}]}).verdict == "revise"
    assert s.QualityReviewOutput.model_validate({"issues": [{"severity": "critical"}]}).issues[0].severity == "minor"
    assert s.PerformanceOutput.model_validate({"health": "great"}).health == "unknown"
    assert s.SeoStrategistOutput.model_validate({"search_intent": "Commercial"}).search_intent == "commercial"


def test_inputs_are_strict() -> None:
    with pytest.raises(ValidationError):
        s.StrategistInput.model_validate({"topics": []})
    with pytest.raises(ValidationError):
        s.StrategistInput.model_validate({"topics": [{"id": "t1", "title": "x"}], "typo_field": 1})
    with pytest.raises(ValidationError):
        s.VisualAsset.model_validate({"name": "x", "media_type": "image/svg+xml", "data": b"x"})
    a = s.VisualAsset(name="cover", media_type="image/png", data=b"\x89PNG\r\n")
    assert s.VisualAsset.model_validate_json(a.model_dump_json()).data == b"\x89PNG\r\n"  # base64 in JSON


# --- deterministic post-processing --------------------------------------------------------------------------------------


def test_strategist_gets_exactly_one_decision_per_topic_with_known_evidence_only() -> None:
    inp = s.StrategistInput(topics=[s.TopicCandidate(id="a", title="A", source_url="https://news.example.com/a"), s.TopicCandidate(id="b", title="B")])
    out = s.StrategistOutput(
        decisions=[
            s.TopicDecision(topic_id="ghost", verdict="valid"),
            s.TopicDecision(topic_id="a", verdict="valid", evidence=[s.Evidence(url="https://news.example.com/a/"), s.Evidence(url="https://invented.example.com/x"), s.Evidence(url="https://kubernetes.io/docs/x#y"), s.Evidence(url="/blog/read"), s.Evidence(url="/blog/never-read")]),
            s.TopicDecision(topic_id="a", verdict="invalid"),
        ]
    )
    seen = Seen(given=frozenset({"https://news.example.com/a"}), fetched=frozenset({"https://kubernetes.io/docs/x"}), read_paths=frozenset({"/blog/read"}))
    got = AGENTS["strategist"].postprocess(out, inp, seen)  # type: ignore[misc]
    assert [(d.topic_id, d.verdict) for d in got.decisions] == [("a", "valid"), ("b", "held")]
    assert [e.url for e in got.decisions[0].evidence] == ["https://news.example.com/a/", "https://kubernetes.io/docs/x#y", "/blog/read"]
    assert got.decisions[1].reasons == ["no decision from the strategist"]


def test_other_postprocessors() -> None:
    seen = Seen(fetched=frozenset({"https://kubernetes.io/docs/a"}))
    r = AGENTS["researcher"].postprocess(  # type: ignore[misc]
        s.ResearcherOutput(facts=[s.ResearchFact(claim="real", source_url="https://kubernetes.io/docs/a"), s.ResearchFact(claim="made up", source_url="https://nowhere.example.com", source_title="X")], sources=[s.ResearchSource(url="https://nowhere.example.com")]),
        s.ResearcherInput(topic="t"),
        seen,
    )
    assert [f.source_url for f in r.facts] == ["https://kubernetes.io/docs/a", ""] and r.sources == []
    seo = AGENTS["seo_strategist"].postprocess(  # type: ignore[misc]
        s.SeoStrategistOutput(internal_links=[s.InternalLink(target_path="/blog/a/"), s.InternalLink(target_path="/blog/b"), s.InternalLink(target_path="https://other.example.com")]),
        s.SeoStrategistInput(title="t", existing_paths=["/blog/a"]),
        Seen(),
    )
    assert [link.target_path for link in seo.internal_links] == ["/blog/a/"]
    rv = AGENTS["quality_reviewer"].postprocess(s.QualityReviewOutput(verdict="approve", issues=[s.ReviewIssue(severity="blocker", problem="wrong flag")]), s.QualityReviewInput(title="t", body="b"), Seen())  # type: ignore[misc]
    assert rv.verdict == "revise"
    assets = [s.VisualAsset(name=n, media_type="image/png", data=b"x") for n in ("cover", "diagram")]
    va = AGENTS["visual_auditor"].postprocess(s.VisualAuditOutput(audits=[s.AssetAudit(name="diagram", verdict="pass"), s.AssetAudit(name="extra", verdict="pass")]), s.VisualAuditInput(assets=assets), Seen())  # type: ignore[misc]
    assert [(a.name, a.verdict) for a in va.audits] == [("cover", "fix"), ("diagram", "pass")]


async def test_a_redirected_page_counts_as_seen_under_both_addresses() -> None:
    # 2026-12-14 KWOK: cncf.io redirected to www.cncf.io; the researcher cited the address the answer showed, which was
    # not recorded, so all 13 facts lost their source.
    class Redirecting(FakeWebApp):
        async def fetch_docs(self, url: str, run_id: str | None = None) -> dict[str, Any]:
            return {"status": 200, "finalUrl": "https://www.kubernetes.io/docs/x/", "title": "X", "body": "<main><p>text</p></main>"}

    seen: list[str] = []
    ctx = ToolContext(Redirecting(), MemoryRetriever(), ("kubernetes.io",), on_source=lambda u, _t: seen.append(u))
    out = await ctx.fetch_allowlisted_docs("https://kubernetes.io/docs/x/")
    assert "www.kubernetes.io/docs/x/" in out
    assert {catalogue_mod.norm(u) for u in seen} == {"https://kubernetes.io/docs/x", "https://www.kubernetes.io/docs/x"}
