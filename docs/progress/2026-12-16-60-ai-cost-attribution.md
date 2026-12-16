## AI cost attribution per article, topic, flow, model and failed work (D-394, KAN-159, 2026-12-16)

- New read-only module `src/lib/editorial/costs.ts`: a run's cost is max(recorded incl. earlier attempts, booked
  calls); an article's cost covers its whole lineage (item, topics, post, drafts, child runs), failed runs included.
- Calendar item details: new expandable "AI cost" section. Results: new expandable "AI cost" section for the period;
  the per-row AI cost uses the same rule (it now includes retried attempts, topic, draft and child runs).
- seo-agent: each Lab research run is booked in `seo_llm_usage` (purpose `lab_research`) by
  `POST /internal/lab/research`.
- Daily read-only reconciliation with LiteLLM's spend (`llm_cost_drift` setting row) and `moks_llm_cost_drift_*`
  gauges. No budget is changed.
- Migration 0117: two partial indexes (rollback file included). User guide updated (Calendar list, Results).
- Tests: `tests/editorial-costs.test.ts`, `tests/editorial-feedback.test.ts`, `seo-agent/tests/test_lab_research.py`.
- Production check (owner, read-only): compare one article's AI cost section with MCP `get_llm_usage` for its runs.
