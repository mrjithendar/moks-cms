## D-391 Stage checkpoints and Resume from failed stage (KAN-177, 2026-12-16)

- **Why.** When drafting failed after its research had finished (a lost writer pod, a model error in draft_topic_flow),
  the only way on was Generate again or Improve, which research the topic again: the same research model calls, paid
  twice, and possibly a different brief. Automatic retries stay off by the owner's choice, so recovery is a person's
  action, and that action should start from the stage that failed.
- **Checkpoint.** After content_research_agent_flow stores a brief, the web app keeps a checkpoint in
  `seo_flow_checkpoints` (migration 0114) keyed by lineage (`calendar:<item id>`), stage (`research`) and the inputs
  hash, pointing at the brief (`output_ref.researchId`). The hash (`seo-agent/app/flows/checkpoints.py`,
  `research_inputs_hash`) is sha256 over a versioned, key-sorted JSON of everything the research reads: the item's
  brief minus the parts that are not research inputs (review comments, images, the current draft, examples and the
  style guide), the feedback, the notes and whether Lab research is on. Only a brief stored as `complete` gets a
  checkpoint: one the web app downgrades to `insufficient` gets none.
- **Resume.** Calendar detail → "Resume from failed stage" (contextual, shown only for a failed draft whose item has a
  checkpoint; `POST /api/admin/seo/calendar/{id}/resume`, admins only, audit `calendar.resume`, 10 per 10 minutes).
  `resumeCalendarDraft` claims the failed draft row with a compare-and-set (`generation_failed` → `generating`), so two
  presses start one run, and starts content_research_agent_flow with `resume: true` and the same feedback or notes as
  the failed run (read from `seo_flow_runs.inputs`). The flow computes the hash, asks
  `POST /editorial/research/{calendarId}/checkpoint`, and on a match skips gather and research (no model calls, tokens
  and cost 0), sets the same result a research run sets (`research_id`, `reused: true`) and ends `research_complete`,
  so the catalogue trigger starts draft_topic_flow from that brief. On no match it says why in the run's outputs
  (`checkpoint.reason`: `no_checkpoint`, `inputs_changed`, `brief_not_complete`, `unavailable`) and researches as usual.
  Generate draft and Improve never send `resume`, so they always research afresh.
- **Deterministic.** The reuse is an equality of hashes and a status check in code. No model decides it.
- **Relay idempotency.** The job relay already sends an Idempotency-Key on `POST /jobs/run` (jobs.py `once`, D-184);
  a replayed request runs the job once (`tests/callback-idempotency.test.ts`, added for KAN-177).
- **Retries.** Unchanged: Automatic retries stay 0 (off) by default; a workflow marked retryable is retried when the
  owner sets a number. Nothing here turns retries on.
- **Metrics.** `seo_flow_stage_checkpoints_total{flow, stage, result}` with result `written`, `reused`, or the reason
  a resume did not reuse.
- **Scope.** Only the research stage is checkpointed. A failure in add_images_to_draft_flow is retried from its own
  page (Retry images), as before. The execution timeline (KAN-180) can show the checkpoint and the reuse from the run's
  outputs; that hook is its follow-up.
- **Rollback.** Revert the commit; `src/db/rollback/0114_flow_checkpoints.down.sql` drops the table (optional: with the
  table gone, a resume answers `unavailable` and researches again, and saving a brief keeps working).
- **Tests.** `seo-agent/tests/test_stage_checkpoints.py` (a draft killed after research, resumed: researcher called
  once, zero research tokens; changed title or notes research again; no checkpoint; an insufficient brief is none; the
  hash's coverage). `tests/flow-checkpoints.test.ts` (store, reuse, reasons, callback, the table rolled back, the resume
  action, two presses at once, refusals, a kickoff that fails puts the draft back). `tests/callback-idempotency.test.ts`
  (a replayed `/jobs/run`).
