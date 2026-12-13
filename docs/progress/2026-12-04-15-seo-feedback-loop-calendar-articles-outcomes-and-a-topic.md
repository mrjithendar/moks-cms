## SEO feedback loop: calendar articles' outcomes and a topic model evaluated against the weights (2026-12-04, D-156)

- **What changed.**
  - Every published calendar article is measured in Search Console and GA4 over days 1–7, 1–28 and 29–56, beside the
    score its topic had at selection (migration 0071 `seo_topic_outcomes`). A window is recorded only once the synced
    data covers it.
  - New flow editorial_feedback_flow (SEO feedback) trains a logistic topic model on those outcomes. It is activated
    only when it ranks held-out articles better than the owner's weights (95 % interval above 0).
  - New calendar tab Results: predicted against measured, by source and category, rank correlation, topic models,
    and Measure and train now.
- **Files.**
  - Migration: `src/db/migrations/0071_editorial_feedback.sql`, rollback `src/db/rollback/0071_editorial_feedback.down.sql`.
  - Web: `src/lib/editorial/feedback.ts`, `src/lib/seo-intel/handlers.ts`, `src/lib/seo-agent/{internal-server,client}.ts`,
    `src/lib/crewai/flows.ts`.
  - UI: `src/app/admin/(growth)/calendar/results/page.tsx`, `src/app/api/admin/editorial/feedback/run/route.ts`,
    `src/components/editorial/{CalendarViews,TopicRankingCard}.tsx`.
  - Guide: `src/lib/user-guide{,-settings}.ts`.
  - Agent: `seo-agent/app/seo_ml/topics.py`, `seo-agent/app/flows/{editorial_feedback,__init__}.py`,
    `seo-agent/app/{webapp,metrics}.py`.
  - Tests: `tests/editorial-feedback.test.ts`, `tests/seo-intel-sync.test.ts`,
    `seo-agent/tests/{test_editorial_feedback,test_contract,test_console,test_tools_api}.py`.
  - Docs: `docs/seo/{DECISIONS,EDITORIAL_AUTOMATION,ML}.md`.
- **Verification.**
  - `npm run typecheck`, `npx eslint` on the changed files.
  - `npx vitest run tests/editorial-feedback.test.ts tests/seo-intel-sync.test.ts`.
  - `cd seo-agent && uv run pytest tests/test_editorial_feedback.py tests/test_contract.py && uv run mypy app && uv run ruff check app tests`.
- **Owner.** Add a schedule for SEO feedback (CrewAI → Schedules) if wanted. Switch on Score with the trained topic
  model only after a model is active.
