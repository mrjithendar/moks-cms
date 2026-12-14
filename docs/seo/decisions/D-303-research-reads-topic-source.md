## D-303 The researcher may read the site a topic was created from (KAN-114 follow-up, 2026-12-14)

- **Why.** The KWOK news topic came from a CNCF blog post (cncf.io). cncf.io is no documentation site, so
  `fetch_allowlisted_docs` refused it and the researcher read nothing about KWOK outside this site: all four verified
  claims rested on the site's own articles, one source, and the brief stopped with "Research insufficient: 1
  independent source(s) … your minimum is 2" (runs 43ec1332 and 5ba80abb). A news topic could not read its own origin.
- **Change (owner's choice of the code fix over adding hosts by hand).** In a flow run, the hosts of the calendar item's
  own sources (`brief.sources`, https only; this site's paths left out; `www.` dropped so both names work) are open to
  `fetch_allowlisted_docs` for that run only, whether web search is on or off:
  - agent: `ToolContext.topic_hosts`, set by the agent runner from the researcher input's `source_urls`
    (`app/tools/__init__.py` `topic_source_hosts`); the fetch then sends the run id;
  - web app: `/fetch-docs` with a run id adds `runTopicSourceHosts(runId)` (the run's `calendar_ids` → their briefs'
    sources) to the hosts its guarded fetcher allows. Same SSRF guard, https only, every redirect hop re-checked.
- **Unchanged.** Other sites stay closed: the documentation allowlist (plus Settings → Agent limits extra hosts) and,
  with web search on, the run's search results. A second source for a news topic (for KWOK, kwok.sigs.k8s.io) still
  needs a documentation host or web search. Sources the workflow gave count towards the minimum as before.
- **Tests.** `seo-agent/tests/test_web_research.py` (refused before, read with the topic host, the run id sent, another
  host still refused); `tests/editorial-web-research.test.ts` (the run's own topic hosts only, https only).
