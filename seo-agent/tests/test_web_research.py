"""D-191 web research, the agent's side: web_search and official_site, the hosts they open to fetch_allowlisted_docs for
the run, and the Editorial Researcher getting them only while the owner's switch is on.

Mocked: the web app (FakeWebApp: the search, the official site and the docs fetch). Not covered here: DataForSEO and the
web app's gate (moks-cms tests/editorial-web-research.test.ts).
"""

from __future__ import annotations

import pytest

from app.flows.content_research import WEB_RULE, minimum_rule, researcher_spec, source_minimum, web_search_on
from app.tools import WEB_TOOLS, ToolContext, build_tools, topic_source_hosts
from tests.conftest import FakeWebApp

ALLOW = ("kubernetes.io",)
RUN = "11111111-2222-4333-8444-555555555555"
NEWS = "https://openai.com/index/introducing-gpt-6-3-astra/"
BLOG = "https://blog.example.com/gpt-6-3"


@pytest.fixture
def web() -> FakeWebApp:
    w = FakeWebApp()
    w.web_results = {"GPT-6.3 Astra announcement": [{"position": 1, "url": NEWS, "title": "Introducing GPT-6.3 Astra", "description": "OpenAI"}, {"position": 2, "url": BLOG, "title": "A blog", "description": ""}, {"position": 3, "url": "http://insecure.example.com/", "title": "x"}]}
    w.official_sites = {"OpenAI": "openai.com"}
    w.docs = {NEWS: "<main><h1>GPT-6.3 Astra</h1><p>Available in the API today.</p></main>", "https://developers.openai.com/api/docs/models": "<main><p>Models</p></main>"}
    return w


async def test_a_search_opens_its_result_hosts_to_the_run_only(web: FakeWebApp) -> None:
    fetched: list[str] = []
    ctx = ToolContext(web, None, ALLOW, on_source=lambda u, _t: fetched.append(u), run_id=RUN)
    refused = await ctx.fetch_allowlisted_docs(NEWS)
    assert "fetch_refused" in refused and "openai.com is not on the documentation allowlist" in refused
    out = await ctx.web_search("GPT-6.3 Astra   announcement")
    assert 'name="web_search_results"' in out and NEWS in out and "insecure.example.com" not in out
    assert ("web_search", RUN, "GPT-6.3 Astra announcement") in web.calls
    page = await ctx.fetch_allowlisted_docs(NEWS)  # the earlier refusal was not kept for the run
    assert 'name="documentation"' in page and "Available in the API today" in page
    assert ("fetch_docs", NEWS.rstrip("/") + "/", RUN) in web.calls and fetched == [NEWS]
    # A host no search returned stays closed.
    assert "fetch_refused" in await ctx.fetch_allowlisted_docs("https://evil.example.net/")


def test_topic_source_hosts_keep_https_hosts_only() -> None:
    urls = ["https://www.cncf.io/blog/kwok", "https://cncf.io/other", "/blog/own-article", "http://plain.example.com/", "https://10.0.0.1/x", "not a url"]
    assert topic_source_hosts(urls) == {"cncf.io"}


async def test_the_topic_source_host_is_open_to_its_run_without_web_search(web: FakeWebApp) -> None:
    """D-303: the article a news topic was created from (cncf.io for KWOK) is read, though it is no documentation site."""
    post = "https://www.cncf.io/blog/2026/12/10/kwok"
    web.docs[post] = "<main><h1>Who uses KWOK</h1><p>KWOK simulates nodes.</p></main>"
    ctx = ToolContext(web, None, ALLOW, run_id=RUN)
    assert "fetch_refused" in await ctx.fetch_allowlisted_docs(post)  # before: refused, as the KWOK run was
    ctx.topic_hosts = topic_source_hosts([post])
    page = await ctx.fetch_allowlisted_docs(post)
    assert 'name="documentation"' in page and "KWOK simulates nodes" in page
    assert ("fetch_docs", post, RUN) in web.calls  # with the run id, so the web app allows the host for this run only
    assert "fetch_refused" in await ctx.fetch_allowlisted_docs("https://evil.example.net/")


async def test_official_site_opens_the_vendor_site_and_its_subdomains(web: FakeWebApp) -> None:
    ctx = ToolContext(web, None, ALLOW, run_id=RUN)
    out = await ctx.official_site("OpenAI")
    assert '"site": "openai.com"' in out
    page = await ctx.fetch_allowlisted_docs("https://developers.openai.com/api/docs/models")
    assert 'name="documentation"' in page
    unknown = await ctx.official_site("Nobody")
    assert '"site": null' in unknown


async def test_a_refused_search_says_why_and_the_research_goes_on(web: FakeWebApp) -> None:
    web.web_search_error = "Web search is off (Editorial calendar → Settings → Research checks → Search the web)."
    ctx = ToolContext(web, None, ALLOW, run_id=RUN)
    out = await ctx.web_search("anything")
    assert 'name="web_search_refused"' in out and "Web search is off" in out
    assert "needs a flow run" in await ToolContext(web, None, ALLOW).web_search("anything")


def test_the_tools_build() -> None:
    names = {t.name for t in build_tools(list(WEB_TOOLS), ToolContext(None, None, ALLOW, run_id=RUN))}
    assert names == {"web_search", "official_site"}


def test_the_researcher_gets_web_search_only_when_the_owner_switched_it_on() -> None:
    off = researcher_spec({"researchRules": {"webSearch": False}})
    assert not set(WEB_TOOLS) & set(off.tools) and WEB_RULE not in off.instructions and not off.prompt_version.endswith("+web")
    assert not web_search_on({}) and not web_search_on({"researchRules": {"webSearch": "yes"}})
    on = researcher_spec({"researchRules": {"webSearch": True, "researcherMaxTokens": 16000}})
    assert set(WEB_TOOLS) <= set(on.tools) and "fetch_allowlisted_docs" in on.tools
    assert WEB_RULE in on.instructions and on.prompt_version.endswith("+length+web") and on.max_tokens == 16000


def test_the_researcher_is_told_the_source_minimum_it_must_pass() -> None:
    # As the web app's requiredSources: news at least one, its own minimum else the article one; evergreen: none unless set.
    assert source_minimum({"collection": "news", "researchRules": {"minSources": 1, "minSourcesNews": 2}}) == 2
    assert source_minimum({"collection": "news", "researchRules": {"minSources": 3, "minSourcesNews": None}}) == 3
    assert source_minimum({"collection": "news", "researchRules": {}}) == 1
    assert source_minimum({"collection": "blog", "researchRules": {"minSources": None, "minSourcesNews": 2}}) == 0
    assert source_minimum({"collection": "blog", "researchRules": {"minSources": True}}) == 0
    assert minimum_rule(0) == ""
    spec = researcher_spec({"collection": "news", "researchRules": {"minSources": 1, "minSourcesNews": 2, "webSearch": True}})
    assert minimum_rule(2) in spec.instructions and "more_source_urls" in spec.instructions
    assert spec.prompt_version.endswith("+length+min+web")
    assert "Source minimum" not in researcher_spec({"collection": "blog", "researchRules": {}}).instructions
