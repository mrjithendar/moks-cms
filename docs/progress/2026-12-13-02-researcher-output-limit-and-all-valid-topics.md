## Researcher output limit and "all valid topics" (2026-12-13, D-189)

- Research checks → **Researcher output limit (tokens)** (`editorial_research.researcherMaxTokens`, 256–64,000,
  default 8,192 = today's): content_research_agent_flow runs the Editorial Researcher with it (calendar brief
  `researchRules.researcherMaxTokens`). The researcher is told the limit and the brief's existing caps (`BRIEF_LIMITS`)
  and asked for a bounded brief. A truncated answer still fails the research, now with where to raise the limit.
- Topic ranking → Scheduling → **All valid topics** (`editorial_ranking.selection.maxPerRun = "all"`): no per-run cap;
  the flow commits the selection five at a time. Publishing times, per day, per week, minimum gap and the preparation
  lead still decide slots; the rest stay valid. Saved values (live: 1) are not changed.
- Files: `src/lib/editorial/research-policy.ts` (new: the settings schema, client-safe), `research.ts`,
  `ranking-policy.ts`, `topic-flows.ts` (`perRunCap`), `seo-agent/callbacks.ts`, `ResearchChecksCard.tsx`,
  `TopicRankingCard.tsx`; agent `flows/content_research.py`, `flows/schedule_topic.py`, `topic_ranking.py`. Docs:
  `docs/seo/EDITORIAL_AUTOMATION.md`, `FLOWS.md`, user guide settings rows. No migration.
- Tests: `tests/editorial-research.test.ts`, `editorial-research-drafting.test.ts`, `editorial-topic-flows.test.ts`;
  agent `test_research_drafting.py`, `test_schedule_topic.py`, `test_topic_ranking.py`.
