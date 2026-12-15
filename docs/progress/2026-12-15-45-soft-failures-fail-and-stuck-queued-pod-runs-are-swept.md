## Soft failures end runs as failed; pod runs stuck in the queue are swept (Phase 01 G-EV-1 and G-RUN-2, 2026-12-15)

Phase 01 backlog items 3 and 4 (both P0, owned by Phase 02), checked again on master `e4f6463` before the change:
both still existed.

- G-EV-1: a run whose flow reported `research_failed`, `research_insufficient`, `images_failed`, `failed_validation`,
  `unverified` or `incomplete` was recorded `succeeded`. `seo-agent/app/runs.py`: `SOFT_FAILED_OUTCOMES` ends these as
  `failed` with `error_type` `outcome` (not retried: a second attempt costs again), with the flow's errors or "it ended
  with the outcome …" as the error. The flows already told the item or draft; nothing chained on these runs' status
  (research → drafting → images key on the outcome). Kept `succeeded` on purpose: `images_partial`, `publish_refused`
  (the publication guard refusing, recorded on the attempt) and `nothing_stored` (validation → scheduling follows it).
  `stopped` and `stalled` already raise, so they were already `failed`.
- G-RUN-2: `recover` skipped every isolated run, and the execution manager has no queue age limit, so a pod run left
  `queued` when no manager runs held its (flow, target) slot for ever. `recover` now fails an isolated run still
  `queued` and untouched for `FLOW_QUEUE_MAX_WAIT_SECONDS` (default 3 hours, enough for a backlog behind
  `FLOW_MAX_CONCURRENT` to drain). `fail_lost(only_queued=True)` and `fail_active(only_from=("queued",))` end it only
  while it is still queued and never retry it, so a pod that claims it meanwhile keeps it.
- Docs: `docs/seo/EXECUTION.md` failure table.
- Tests: `tests/test_execution.py` (queued past the bound is failed and frees its target; a backlog below the bound is
  kept; a run a pod claimed is never ended), `tests/test_research_drafting.py` and `tests/test_quality_flows.py`
  (soft outcomes end `failed`/`outcome`). All 7 changed or new tests fail on the old `runs.py`.
- Not changed: running isolated runs (the manager and the Job deadline end them), the other Phase 02 P1 items
  (tracked in `docs/engineering/implementation-progress.md`).
