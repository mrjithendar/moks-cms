## Live drafting flows on the stage ledger, and the Replay buttons (D-411, KAN-206, 2026-12-17)

- draft_topic_flow and optimize_article_flow now save their draft through the stage ledger when `FLOW_RECOVERY` is on:
  the save is a keyed side effect, so a resumed or repeated attempt with the same content reuses it instead of saving
  it again, and changed content invalidates the old checkpoint. With `FLOW_RECOVERY` off nothing changes.
- An unconfirmed draft save is settled from the draft's status (`ready_for_review`: saved; `generating`: not saved;
  anything else: a person decides).
- The run page (`/admin/crewai/runs/{id}`) lists the run's stage checkpoints with Replay and, for an unconfirmed
  effect, "It happened" / "It didn't happen", through the audited admin routes. No migration.
- Tests: `seo-agent/tests/test_flow_recovery_live.py` (real drafting flows, fixtures only) and
  `tests/stage-replay-panel.test.tsx`. Nothing deployed.
- Follow-up: invalidated stages now mark only the Lab evidence of the revision (draft) they made, not the whole
  article's (`src/lib/editorial/stage-checkpoints.ts` invalidateFrom; tested in `tests/flow-recovery.test.ts`).
