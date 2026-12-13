## Topic discovery: X capability probe, trends and searches, news, Search Console, merged topics (2026-12-04, D-150)

- **What changed.**
  - A new agent flow, `editorial_discovery_flow`, gathers topics from:
    - X trends for configured places;
    - X searches (post counts for growth, recent posts for engagement), only on endpoints the last capability check
      found open;
    - the content sources' stories (fetched in the same run);
    - Search Console gaps and content ideas.
  - It merges the same story by meaning, checks site coverage, and stores topic candidates with their measurements.
  - The X capability probe records which endpoints this account may call: Check X access, or the Service status Test.
  - Spam and quality filters apply to X posts.
  - Trend snapshots keep the history.
  - X topic spikes' monthly cap now covers all X requests.
  - New section Settings → Editorial calendar → Topic discovery, with Run now and the last runs.
- **Files.**
  - Migration: `src/db/migrations/0069_editorial_discovery.sql` (+ rollback).
  - Discovery code: `src/lib/editorial/{discovery-policy,discovery,x-api}.ts`; `src/lib/editorial/integrations.ts`
    (X Test = probe); `src/lib/seo-intel/x-topics.ts` (shared cap).
  - Wiring: `src/lib/seo-agent/{internal-server,client}.ts`, `src/lib/crewai/flows.ts`.
  - API: `src/app/api/admin/editorial/discovery/{settings,x-capabilities,run}/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/topic-discovery.tsx`,
    `src/components/editorial/TopicDiscoveryCard.tsx`, `src/lib/settings-areas.ts`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - SEO agent: `app/flows/editorial_discovery.py`, `app/flows/__init__.py`, `app/webapp.py`, `app/metrics.py`.
  - Tests: `tests/editorial-discovery.test.ts`; agent `tests/test_editorial_discovery.py`, `test_contract.py`,
    `test_tools_api.py`.
- **Commands (local, rebased on 7f47cc1f).**
  - `vitest run`: 2041 passed. Failures: `site-files` (known local-only with `SITE_CONFIG_DIR`), and the migration 0011
    rollback test, now fixed (rolls back 0069 first; 24 passed).
  - `tsc` and `eslint` on the changed files: clean.
  - seo-agent:
    - `pytest`: 853 passed. 7 failed: the known LightGBM tests (no `libomp` on this Mac).
    - The 4 registry/contract tests this PR touches now pass, and `test_editorial_discovery.py` passes 6 tests.
    - `ruff` and `mypy app`: clean.
- **Manual steps.**
  1. After the release and a jithendar.com deploy with restart=crews, open Settings → Editorial calendar → Topic
     discovery.
  2. Press Check X access (four X requests).
  3. Add places and searches, switch discovery on, and Run now.
  4. Add a schedule in AI & SEO → Schedules (flow Topic discovery) if wanted.
  5. Nothing reaches the calendar until topic ranking (next PR).
