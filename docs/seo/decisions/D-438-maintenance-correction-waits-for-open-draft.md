## D-438 A tested maintenance correction waits for an open draft and never takes over another flow's (Phase 13 review, 2026-12-17)

- **Why.** A review of Phase 13 (D-356) on master found two faults in how a correction that passed its lab test
  reaches the review queue (`submitCorrection` in `src/lib/editorial/maintenance.ts`):
  1. `reserveDraft` returns the article's open draft when one exists. Content maintenance filled any open draft still
     in `generating` with no changes, also one that another flow (a weekly or manual optimisation draft, a CrewAI run)
     had reserved and was still writing. That writer then overwrote the correction without a trace, while the
     maintenance row said `submitted`; after approval `applied_fixes` named fixes the article never got.
  2. When another draft was open at that moment, the correction stayed `passed` with no draft forever: a scan proposes
     only when there is no correction or it failed, and nothing retried the submission. The article showed Correction
     proposed and Needs attention said "being tested in the lab", until someone edited the article.
- **What changed.** `submitCorrection` fills only a draft it reserved itself (trigger `maintenance`, no CrewAI thread,
  still generating, no changes) and says why it did not submit: waiting (another open draft), edited (the next scan
  discards it, as before) or invalid (the correction fails with the validator's reason instead of retrying).
  `scanPost` submits a `passed` correction once no draft is open, without another lab run. Needs attention says a
  tested correction waits for the article's open draft.
- **Not changed.** No migration, no new state, no change to statuses, the lab, approval or what readers see. Nothing
  writes to a published article except an editor's approval.
- **Tests.** `tests/editorial-maintenance.test.ts`: a correction passes its lab run while another flow's draft is
  generating; that draft is untouched, the correction waits, and after the draft is rejected the next scan submits it.
  The test fails on master before this change.
- **Rollback.** Revert the commit.
