## Editorial automation metrics, traces and dashboard (2026-12-04, D-157)

- **What changed.**
  - The web app exports `moks_editorial_*` metrics:
    - counters: state changes, the editorial tick, publishing holds, images in drafts, X requests, measured windows;
    - database gauges: items per state and the oldest wait per state, topics, pause and policy, discovery health, X
      endpoint answers and monthly requests, the topic model, outcomes.
  - The SEO agent exports `seo_editorial_*` counters: topics found per source, research checks, planned topics and
    feedback trainings.
  - An `editorial.tick` trace span.
  - Dashboard *MOKS-CMS – Editorial AI Automation* in mrjithendar/monitoring.
- **Files.**
  - Web: `src/lib/metrics.ts`, `src/lib/scheduler.ts`, `src/lib/editorial/{pipeline,publishing,images,x-api,feedback}.ts`.
  - Agent: `seo-agent/app/metrics.py`, `seo-agent/app/crews/research_gate.py`,
    `seo-agent/app/flows/editorial_{discovery,selection,feedback}.py`.
  - Tests: `tests/editorial-metrics.test.ts`, `seo-agent/tests/test_{research_gate,editorial_selection,editorial_feedback}.py`.
  - Docs: `docs/OBSERVABILITY.md`, `docs/seo/{DECISIONS,EDITORIAL_AUTOMATION}.md`.
- **Verification.**
  - `npx vitest run tests/editorial-metrics.test.ts`.
  - `cd seo-agent && uv run pytest tests/test_research_gate.py tests/test_editorial_selection.py tests/test_editorial_feedback.py`.
  - In mrjithendar/monitoring: `python3 scripts/format_dashboards.py && python3 scripts/check_dashboards.py && pytest tests`.
