## Discovery Activity and hourly topic scheduling (D-309, admin redesign phase 5, 2026-12-15)

- Web: new `src/lib/editorial/discovery-activity-policy.ts`, `src/lib/editorial/discovery-activity.ts` and
  `src/components/editorial/DiscoveryActivity.tsx`, mounted on `src/app/admin/(growth)/calendar/discovery/page.tsx`;
  `runTopics` exported from `discovery-funnel.ts`; `scheduleWaiting` in `topic-flows.ts`; `discoveryFinish` returns
  `validWaiting`; user guide (Topic discovery funnel, Schedule topics).
- seo-agent: `find_content_topics.py` puts `valid_waiting` in its result; `workflows/catalogue.py` adds
  `schedule_after_discovery` as a second event trigger of schedule_topic_flow.
- Tests: new `tests/editorial-discovery-activity.test.ts`; `tests/editorial-topic-flows.test.ts`;
  `seo-agent/tests/test_find_content_topics.py`.
- Commands: lint, typecheck, unit tests, build and the seo-agent checks were not run locally (the project's packages
  were not run in this session); they run in CI on the pull request.
- No migration, setting or deployment change. After release, Editorial → Discovery shows Discovery activity, and
  the next hourly discovery run with nothing to validate starts scheduling when valid topics wait.
- Open: the Calendar workspace mounts the section once phases 3–4 land.
