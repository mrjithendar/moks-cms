## Article lineage across agents and immutable stage references (D-410, KAN-205, Phase 26, 2026-12-17)

What changed:

- **seo-agent.** New `app/lineage.py`: the six lineage ids (article, revision, Calendar item, run, stage, attempt),
  W3C baggage in and out, the per-stage tally of model calls (tokens, cost and its source, models and aliases, prompt
  and skill references), the immutable stage record and its stores, and a redacting span exporter. Wired into
  `flows/base.py` (each step opens a tally and writes its record when it ends, whatever the outcome), `llm.py` and
  `llm_gateway.py` (tally and LiteLLM metadata), `agents/executions.py` (skill references), `runs.py` (attempt),
  `webapp.py`, `lab_research.py`, `flows/lab_verify.py`, `execution/lab.py` and `lab_runner.py` (baggage to the web
  app, Lab research and verify, the Lab Job and its callback), `main.py` (store, incoming baggage on Lab routes) and
  `tracing.py` (redacting exporter when export is on). `scripts/db-role.sql` grants INSERT on the new table.
- **Database.** Migration `0121_stage_executions.sql` (new table `seo_stage_executions`, unique per run, stage and
  attempt, UPDATE refused by a trigger) with rollback `src/db/rollback/0121_stage_executions.down.sql`.
- **Web app.** `src/lib/lineage.ts` (baggage, flags, canonical JSON digest matching the agent's, redacting span
  processor), kickoff baggage in `src/lib/seo-agent/client.ts`, lineage on the callback span in
  `internal-server.ts`, the processor in `src/instrumentation.ts`. `src/lib/editorial/lineage.ts` reads stage records
  for the timeline; `timeline.ts`, the timeline API route, `RecordDetails.tsx` and `TimelineSection.tsx` show an
  expandable "Stage details" part per run, trace ids and links for a real admin only.
- **Flags.** `LINEAGE_EXPORT_ENABLED` (default off), `EDITORIAL_TIMELINE_STAGE_DETAILS` (default on), `TRACE_UI_URL`
  (optional, https only). Publishing, queued jobs, live posts and production settings are unchanged.

Tests: `seo-agent/tests/test_lineage.py` (one article through discover, research, write with a failed and retried
attempt, Lab verify, publish and re-verify; callbacks; prompt change; missing telemetry; baggage; redaction; metric
labels), `tests/lineage.test.ts`, `tests/editorial-lineage.test.tsx` (migration, cost across stages and retries,
prompt change, missing telemetry, restricted access, API, callback span). `seo-agent/tests/test_observability.py`'s
fixture now adds its exporter to whichever tracer provider exists, so the two files pass in either order.

Open: the Lab recipe digest is not yet passed from the Lab planner, and Lab research's estimated cost is not yet
tallied (it is booked in the service process). Manual steps: apply migration 0121 and the db-role grant together;
set `TRACE_UI_URL` and `LINEAGE_EXPORT_ENABLED=true` only when the tracing backend is ready.
