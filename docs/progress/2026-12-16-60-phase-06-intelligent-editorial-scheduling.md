## Phase 06: intelligent editorial scheduling (D-350, 2026-12-16)

- **What changed.** Editorial strategies by fixed rules, the Phase 05 opportunity score in SEO opportunity
  (weights-v2), category diversity in a run's selection with Spread categories on, a reason for every topic left
  waiting, the owner's per-run limit enforced by the web commit too (G-CFG-1), and at most five drafts started at once
  per run (G-CFG-2). See D-350.
- **Files.** `seo-agent/app/topic_ranking.py`, `seo-agent/app/flows/schedule_topic.py`,
  `src/lib/editorial/topic-flows.ts`, `src/lib/user-guide.ts`; tests `seo-agent/tests/test_schedule_topic.py`,
  `seo-agent/tests/test_topic_ranking.py`, `tests/editorial-topic-flows.test.ts`; docs D-350, the tracker.
- **Tests.** The mandatory seven-topic, five-limit test (agent and web), concurrent workers, active and expired
  claims, unavailable slots, per-day limits, the web-side limit, the drafting guard, strategies, spread and the
  discovery trigger (fires with nothing new, not when discovery is disabled).
- **Open.** With the topic finder off in production, the hourly reconsideration does not run; validation runs and
  manual Schedule runs still schedule. No migration; no manual steps.
