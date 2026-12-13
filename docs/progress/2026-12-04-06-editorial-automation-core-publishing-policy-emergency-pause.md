## Editorial automation core: publishing policy, emergency pause, pipeline states, limits (2026-12-04, D-148)

- **Why.** The owner's brief for an AI-driven editorial calendar asks for automatic publishing only under a policy the
  admin chooses. Since #273 every dated item scheduled itself after its draft landed, before its cover existed.
- **What changed.**
  - Setting `editorial_automation` with its section, Settings → Editorial calendar → Publishing and scheduling.
  - API: `PUT /api/admin/editorial/settings` and `POST /api/admin/editorial/pause`.
  - Pipeline states and history (migration `0068_editorial_automation.sql`).
  - The worker's editorial tick: images → checks → policy, with slots under the admin's limits in the site's time
    zone, and news first.
  - The publish tick: per-post isolation, pause, re-check, backoff, `publish_failed`.
  - The calendar: a banner with the policy and Pause / Resume, a pipeline pill and note per item, and a Settings link.
  - The news flow no longer sends a publish delay.
  - Fixed: Improve feedback over 2,000 characters, and a draft stuck "writing" when kickoff fails.
- **Files.**
  - Pipeline core: `src/lib/editorial/{policy,settings,pipeline,publishing,slots,zoned}.ts`,
    `src/db/migrations/0068_editorial_automation.sql` (+ rollback).
  - API: `src/app/api/admin/editorial/{settings,pause}/route.ts`.
  - Settings UI: `src/app/admin/settings/sections/editorial-publishing.tsx`,
    `src/components/editorial/{EditorialPublishingCard,AutomationBanner,PauseAutomationButton}.tsx`,
    `src/lib/settings-areas.ts`, `src/app/admin/settings/sections/index.ts`, `src/components/guide/GuideBrowser.tsx`.
  - Calendar UI: `src/app/admin/(growth)/calendar/page.tsx`, `src/components/seo/CalendarItemCard.tsx`,
    `src/app/api/admin/seo/calendar/[id]/route.ts`.
  - Calendar and publishing code: `src/lib/posts.ts`, `src/lib/scheduler.ts`, `src/lib/seo-intel/{calendar,calendar-schedule,handoff}.ts`.
  - Agent callbacks and orchestration: `src/lib/seo-agent/{orchestrate,callbacks}.ts`, `src/lib/news/callbacks.ts`.
  - SEO agent: `seo-agent/app/flows/news.py`.
  - Guide: `src/lib/user-guide.ts`, `src/lib/user-guide-settings.ts`.
  - Docs: `docs/seo/DECISIONS.md`, `docs/seo/EDITORIAL_AUTOMATION.md`, `AGENTS.md` (rule 10).
  - Tests: `tests/editorial-automation.test.ts` (new), `tests/unified-news-calendar.test.ts`,
    `tests/seo-intel-cms.test.ts`, `tests/post-atomicity.test.ts`, `seo-agent/tests/test_news_flows.py`.
- **Commands (local).**
  - Full `vitest run` before rebasing (on abc9a015): 2022 passed. 2 failed:
    - `site-files` is a known local-only failure with `SITE_CONFIG_DIR` set; it passes without it.
    - The migration 0011 rollback test was fixed by rolling back 0068 first.
  - After rebasing on 2b51555e: `tsc --noEmit` passes, and 14 affected files have 226 tests passing.
  - `eslint` on the 33 changed TS files: clean.
  - seo-agent: `pytest tests/test_news_flows.py tests/test_content_jobs.py tests/test_contract.py` (30 passed),
    `ruff` and `mypy` on `flows/news.py`: clean.
  - `next build` was not run (worktree with linked packages; CI builds it).
- **Manual steps.**
  1. After the release, choose a publishing policy in Settings → Editorial calendar. Until then nothing publishes by
     itself. This is a change from #273, which published every dated item.
  2. Set limits and times if wanted.
  3. The news flow change needs the runner image deployed (jithendar.com deploy, restart=crews). The web app ignores the
     old delay either way.
