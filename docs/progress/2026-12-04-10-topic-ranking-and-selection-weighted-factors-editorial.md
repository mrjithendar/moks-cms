## Topic ranking and selection: weighted factors, Editorial planning crew, calendar entries with a plan (2026-12-04, D-151)

- **What changed.**
  - Discovered topics are scored with the owner's weights over 12 factors (or an evaluated topic model), and each
    score is explained.
  - Topics are selected by the owner's minimum score and cap, or picked by a person. Repeats and already-covered
    topics are rejected with the reason.
  - New code crew `planning` (Editorial planner) plans each selected topic.
  - New flow `editorial_selection_flow` turns each plan into a calendar entry with keywords, intent, outline, gap,
    opportunity, sources and a proposed slot (categories spread optionally).
  - New section Settings → Editorial calendar → Topic ranking, with the ranked list and Select / Reject / Restore.
  - The calendar card shows the topic's score and plan.
  - DataForSEO lookups for topics are optional.
- **Files.**
  - Migration: `src/db/migrations/0070_editorial_ranking.sql` (+ rollback).
  - Ranking code: `src/lib/editorial/{ranking-policy,ranking-score,ranking}.ts`.
  - Changed library code: `src/lib/editorial/{pipeline,slots,discovery}.ts`, `src/lib/seo-intel/{calendar,dataforseo}.ts`,
    `src/lib/seo-agent/{internal-server,client,skills}.ts`, `src/lib/crewai/flows.ts`.
  - API: `src/app/api/admin/editorial/{ranking/settings,ranking/score,topics/[id],selection/run}/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/topic-ranking.tsx`,
    `src/components/editorial/TopicRankingCard.tsx`, `src/lib/settings-areas.ts`.
  - Calendar page: `src/app/admin/(growth)/calendar/page.tsx`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - SEO agent: `app/crews/planning.py`, `app/flows/editorial_selection.py`, `app/flows/editorial_discovery.py`,
    `app/crews/{config,editorial}.py`, `app/flows/{__init__,base}.py`, `app/main.py`, `app/webapp.py`,
    `app/metrics.py`.
  - Tests: `tests/editorial-ranking.test.ts`; agent `tests/test_editorial_selection.py`, `test_editorial_discovery.py`,
    `test_skills.py`, `test_contract.py`, `test_tools_api.py`.
- **Also fixed.** master's seo-agent CI since #295: `test_console.py` (Postgres-only, skipped locally until now)
  compares the default schedules with CRON_FLOWS. The discovery and selection flows have no default schedule by
  design, so they are left out of that comparison.
- **Commands (local, rebased on f1f196c9).**
  - `vitest run`: 2051 passed. 1 failed: `site-files`, known local-only with `SITE_CONFIG_DIR`.
  - `tsc`: pass.
  - seo-agent `pytest` with `SEO_AGENT_TEST_DATABASE_URL` (local Postgres + pgvector): 883 passed. 7 failed: the
    known LightGBM tests (no `libomp` here).
  - `ruff` and `mypy app`: clean.
- **Manual steps.**
  1. After the release, deploy jithendar.com with restart=crews.
  2. Set weights and, if wanted, a minimum score in Settings → Editorial calendar → Topic ranking, then press Score
     now.
  3. Select topics, or set the minimum score and "select after discovery".
  4. The new crew is a code default: run crewconfig Write to Git so jithendar.com's crewconfig/ includes it (see
     crewconfig code-default drift).
