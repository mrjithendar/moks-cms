## Phase 14: bounded performance audit, batched internal-linking queries, owned schedules named (2026-12-16)

Phase 01 rows 28 and 29 (G-DUP-4, G-AI-5, G-PERF-4).

- `seo-agent/app/flows/performance_audit.py`, `app/config.py`, `app/admin_settings/groups/agent_limits.py`: a
  performance audit run that names no `deep_max` used to analyse every flagged article on cms-primary. It now analyses
  at most `SEO_PERFORMANCE_DEEP_MAX` (default 10, 0 to 200, shown under the agent's limits in Settings), most-seen
  first; a run's own `deep_max` still wins. The stored report's `summary.deep_max` is the limit that applied.
- `src/lib/seo-agent/callbacks.ts`, `internal-server.ts`: `POST /internal/seo-agent/gsc/queries/articles` returns the
  same 28-day queries as `GET /gsc/queries` for up to 100 articles at once.
- `seo-agent/app/flows/maintenance.py`, `app/webapp.py`: `internal_linking_flow` asks for each article's queries once
  per run, one call per source article and its similar articles (it used to make about 650 calls a weekly run). An
  older web app that answers 404 gets the per-article calls, so the agent and web images can roll out in either order.
- `src/lib/seo-agent/config.ts`: `FLOW_OWNED_JOB_SCHEDULES` names the built-in schedule that covers each job type the
  scheduler leaves to the agent. `recommendations` is not unscheduled: the weekly recommendations schedule refreshes
  the rules every Monday; `recommendations_flow` stays the on-demand run. No schedule or flow was added or removed.

No migration and no model, provider or cost change (the audit can only cost less). Tests: seo-agent
`test_performance_intelligence.py` (settings cap), `test_flows.py` (one batched call; 404 fallback); web
`seo-agent-gsc-batch.test.ts`, `seo-job-flows.test.ts` (each owned job has a seeded schedule).

Rollback: revert the PR. To bring back the old audit behaviour without a revert, set `SEO_PERFORMANCE_DEEP_MAX=200`.
