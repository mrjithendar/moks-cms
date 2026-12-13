## Performance intelligence: SEO strategy and content performance audits (D-182, 2026-12-06)

- **Why.** The owner's Phase 9 brief: `seo_strategist_flow` and `content_performance_audit_flow` on the Phase 3 agents
  and the existing SEO integrations, recommendation-only, with actual metrics kept apart from estimates and missing data.
- **What changed.**
  - seo-agent `app/agents/performance.py`: task variants of the SEO Strategist (`SEO_STRATEGY`, cms-primary) and the
    Content Performance Analyst (`CLASSIFY` cms-fast, `DEEP_AUDIT` cms-primary), their schemas, and the deterministic
    checks (labels against numbers, numbers against the input, dates matched whole, strategy items need cited facts
    and a published target). `agents/runner.py`: `run_agent` accepts an `AgentSpec` (a catalogue agent only).
  - seo-agent `app/flows/seo_strategy.py`, `app/flows/performance_audit.py` (inputs `window_days` 7/30/60/90 and
    `deep_max`); registered in SPECS, FLOW_INFO and CRON_FLOWS; `webapp.py` client methods.
  - Web `src/lib/seo-intel/performance/`: `metrics.ts` (per-article window data with basis), `freshness.ts`,
    `strategy.ts` (numbered facts), `callbacks.ts` (data and store callbacks), `reports.ts` (read side for Phase 10);
    four internal routes `POST /performance/{audit,strategy}[/data]`.
  - Recommendations: `origin`, `report_id` and evidence `basis` stored and listed; pending crew recommendations kept
    out of automatic drafting in `drafts.ts`, `seo-agent/callbacks.ts weeklyCandidates` and `optimize.ts` until
    approved; the Recommendations page names the proposing agent and shows each evidence number's basis.
  - Migration `0079_performance_intelligence.sql` (+ rollback): `seo_performance_reports`, `seo_performance_articles`,
    `seo_recommendations.origin` / `report_id`, `seo_recommendation_evidence.basis`.
  - CrewAI catalogue (`src/lib/crewai/flows.ts`): both flows under Insights, schedulable.
  - Docs: `docs/seo/PERFORMANCE_INTELLIGENCE.md`, `docs/seo/DECISIONS.md` D-182, `docs/seo/FLOWS.md`,
    `docs/seo/CREWS.md`, `seo-agent/README.md`, the user guide.
- **Tests.** `seo-agent/tests/test_performance_intelligence.py` (27), `tests/seo-performance-intelligence.test.ts` (15).
- **Manual steps.** Optional: schedule `content_performance_audit_flow` daily in CrewAI console → Schedules with inputs
  such as `{"window_days": 30}` (one schedule per window you want), and `seo_strategist_flow` when wanted. Neither has a
  built-in schedule. Leave `SEO_CREW_MODELS` without an entry for `performance_intelligence.performance_analyst` to keep
  fast classification and primary analysis apart.
