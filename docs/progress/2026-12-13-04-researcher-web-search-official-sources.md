## Researcher web search; only official sources count (D-191, 2026-12-13, KAN-13)

- Research checks → **Search the web** (`editorial_research.webSearch`, off) and **Web searches per research**
  (`webSearchMaxPerRun`, empty = no cap beyond the DataForSEO budget). With it on, content_research_agent_flow's
  Editorial Researcher gets `web_search` (DataForSEO Google SERP) and `official_site`; it may read any result for the
  run; only official sources (documentation sites, confirmed vendor sites) found that way count towards the minimum.
  Sites count by registrable domain; this site's own full URL counts as its path.
- Files: `src/lib/editorial/web-research.ts` (new), `research-briefs.ts`, `research-policy.ts`, `research.ts`,
  `seo-agent/callbacks.ts` (`fetchDocs` with `runId`, brief `researchRules.webSearch`), `internal-server.ts` (two
  routes), `seo-intel/dataforseo.ts` (`dataforseo_research` spend), `ResearchChecksCard.tsx`, `user-guide-settings.ts`;
  agent `app/tools/__init__.py` (two tools, run-scoped hosts), `app/webapp.py`, `app/agents/runner.py` (run id),
  `app/flows/content_research.py`. Docs: `docs/seo/EDITORIAL_AUTOMATION.md`, D-191. No migration.
- Tests: `tests/editorial-web-research.test.ts` (new, 9), `editorial-research.test.ts`,
  `editorial-research-drafting.test.ts` (32 pass); agent `tests/test_web_research.py` (new, 5), `test_tools_api.py`,
  `test_contract.py`, `conftest.py`. Agent suite: 1,192 pass; the 6 LightGBM tests fail locally only (no libomp), as
  on master. tsc, eslint, ruff, mypy clean.
- Manual after release: switch on Search the web, then generate the GPT-6.3
  Astra item again. Its last run (a5c0b706) was also cut off at the researcher output limit of 8,192 tokens; that limit
  is the owner's to raise in the same settings.
