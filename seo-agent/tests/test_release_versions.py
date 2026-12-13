"""D-214 release_versions, the agent's side: the tool's input, the registry page it marks as read (so the researcher can
cite it and the fact keeps its source), the retry of a transient failure, and the researcher and gap check holding it.

Mocked: the web app (FakeWebApp.release_versions). Not covered here: the registries' APIs and the web app's parsing
(moks-cms tests/editorial-release-versions.test.ts).
"""

from __future__ import annotations

from app.agents import schemas as a
from app.agents.catalogue import AGENTS, Seen, _researcher
from app.flows.gap_research import GAP_NOTES
from app.tools import ALLOWED_TOOLS, ToolContext, build_tools
from tests.conftest import FakeWebApp

AWS = "https://registry.terraform.io/providers/hashicorp/aws/6.69.1"
ANSWER = {
    "ecosystem": "terraform-provider",
    "name": "hashicorp/aws",
    "sourceUrl": AWS,
    "latest": {"version": "6.75.0", "publishedAt": "2026-12-03T20:04:31Z"},
    "recent": [{"version": "6.75.0", "publishedAt": "2026-12-03T20:04:31Z"}],
    "requested": {"version": "6.69.1", "exists": True, "publishedAt": "2026-10-01T10:00:00Z"},
}


def ctx_for(web: FakeWebApp, fetched: list[str]) -> ToolContext:
    return ToolContext(web, None, ("developer.hashicorp.com",), on_source=lambda u, _t: fetched.append(u))


async def test_a_version_answer_carries_the_registry_page_and_counts_as_read() -> None:
    web = FakeWebApp(releases={"terraform-provider hashicorp/aws 6.69.1": ANSWER})
    fetched: list[str] = []
    ctx = ctx_for(web, fetched)
    out = await ctx.release_versions("terraform-provider  hashicorp/aws 6.69.1")
    assert 'name="release_versions"' in out and AWS in out and '"exists": true' in out and "6.75.0" in out
    assert fetched == [AWS]
    # The researcher's postprocess keeps a fact citing the registry page: it was read in this execution.
    inp = a.ResearcherInput(topic="Terraform")
    fact = a.ResearchFact(claim="hashicorp/aws 6.69.1 exists", evidence="registry", source_url=AWS)
    res = _researcher(a.ResearcherOutput(facts=[fact], sources=[a.ResearchSource(url=AWS)]), inp, Seen(fetched=frozenset(fetched)))
    assert res.facts[0].source_url == AWS and [s.url for s in res.sources] == [AWS]
    again = await ctx.release_versions("terraform-provider hashicorp/aws 6.69.1")
    assert again == out and sum(1 for c in web.calls if c[0] == "release_versions") == 1  # one lookup per run


async def test_an_unknown_ecosystem_or_a_missing_name_is_refused_without_a_call() -> None:
    web = FakeWebApp()
    ctx = ctx_for(web, [])
    for q in ("maven org.apache:commons 1.0", "pypi", ""):
        out = await ctx.release_versions(q)
        assert 'name="release_versions_refused"' in out and "terraform-provider hashicorp/aws 6.69.1" in out
    assert not [c for c in web.calls if c[0] == "release_versions"]


async def test_a_package_the_registry_does_not_have_is_a_failure_with_its_reason() -> None:
    web = FakeWebApp()
    fetched: list[str] = []
    out = await ctx_for(web, fetched).release_versions("pypi no-such-package")
    assert 'name="release_versions_failed"' in out and "not in the pypi registry" in out and fetched == []


async def test_a_transient_failure_is_tried_once_more() -> None:
    answers = [
        {"ecosystem": "npm", "name": "next", "status": 0, "error": "Request failed: timeout"},
        {
            "ecosystem": "npm",
            "name": "next",
            "sourceUrl": "https://www.npmjs.com/package/next/v/15.1.0",
            "latest": {"version": "16.0.0", "publishedAt": None},
            "recent": [],
            "requested": {"version": "15.1.0", "exists": True, "publishedAt": None},
        },
    ]

    class Flaky(FakeWebApp):
        async def release_versions(self, ecosystem: str, name: str, version: str | None = None) -> dict:
            self.calls.append(("release_versions", ecosystem, name, version))
            return answers.pop(0)

    web = Flaky()
    out = await ctx_for(web, []).release_versions("npm next v15.1.0")
    assert 'name="release_versions"' in out and "15.1.0" in out and len([c for c in web.calls if c[0] == "release_versions"]) == 2


def test_the_researcher_holds_the_tool_and_the_gap_check_asks_for_it() -> None:
    assert "release_versions" in ALLOWED_TOOLS and "release_versions" in AGENTS["researcher"].tools
    assert "release_versions" not in AGENTS["writer"].tools  # the writer works from the brief's facts only
    assert "release_versions" in AGENTS["researcher"].instructions and "release_versions" in GAP_NOTES
    [spec] = build_tools(["release_versions"], ToolContext(None, None, ()))
    assert "terraform-provider hashicorp/aws" in spec.description
