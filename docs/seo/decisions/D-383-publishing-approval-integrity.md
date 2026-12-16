## D-383 Publishing approvals, version integrity, mandatory blockers and transactional audit records (KAN-184, 2026-12-16)

- **Why.** Requirement 08 of the enterprise hardening epic (KAN-158): the post-Phase-15 review left Phase 12
  "Mostly met" with four gaps. (1) The 0107 trigger let an update rewrite a publishing record's detail as long as
  both texts read the same once every email address was replaced, so one address could be swapped for another.
  (2) The quality review's Approve (`approvalFromQualityReview`) recorded an approval with none of
  `approvePublication`'s state checks: it approved an already published item. (3) Approving an optimization draft to
  publish later wrote its governance record best effort (`noteDraftAudit`): a change to a live post could be
  scheduled with no approval on record. (4) Settings, Pause and Resume wrote their audit entries after the change had
  committed (G-EV-4), and under the action names `editorial.*`, which had no severity (the emergency stop logged as
  info).
- **What changed.**
  1. Migration 0110 replaces `seo_publication_audit_immutable()`. The one update allowed is still the personal-data
     erasure, now exactly: who acted becomes "erased user" (actor_id null only with that), and the detail may change
     only by replacing one address that the record holds, everywhere it appears, with "erased user". The erasure
     (`lib/privacy/service.ts`) names the address in the transaction-local setting `moks.erased_address`, so an
     address inside a longer one is erased as its regular expression does it; an erasure run by hand is checked
     against the addresses in the record. DELETE and TRUNCATE stay refused.
  2. One approval function. `approvalFromQualityReview` is `approvePublication` with source "quality": the same state
     checks (published, publishing, draft not ready), the quality checks, the critical blockers. The critical
     blockers are read through eligibility's `gates.critical`, the reader every publish path uses (requirement 3 of
     `publicationEligibility`), so an approval and a publication never disagree. The approval, its append-only
     record (one statement, D-354) and its `seo.calendar.approve` security-log entry commit in one transaction. The
     record says `blockersChecked: true`.
  3. `approveDraft` (publish later) and the agent's `recordApproval` write the schedule or the approval, the
     governance record (`appendDraftAudit`, strict) and the security-log entry in one transaction: no record, no
     schedule.
  4. `saveEditorialSettings` and `setPaused` write `editorial.settings.update` (before and after),
     `editorial.pause` and `editorial.resume` inside the settings transaction, under its advisory lock; the two
     routes no longer write them. Severities: pause warning, resume and settings notice.
  5. `moks_editorial_publication_refused_total{path, reason}`: refusals on the approve, quality, save, request, tick
     and draft paths, by eligibility reason code or the approval's own (critical_blocker, quality_check, state,
     forbidden, approval_stale, request_text_changed). Waits (not due, images running) are not counted.
- **Already true, now tested on every path.** A critical blocker refuses Calendar Approve, the quality review's
  Approve, an admin's publishing or scheduling save, an API key's save, the publish tick for a scheduled post and a
  Git push with or without publish rights (`tests/publishing-approval-integrity.test.ts`). API keys never approve.
- **Deliberate exemption.** A rollback (`rollbackToVersion`) restores, exactly, a version that was published before;
  it does not read the critical blockers again, so a rollback stays possible while a check fails on the current
  text. Its record says `blockersChecked: false`.
- **Contradicted claims.** KAN-161 (D-376, merged) marks a claim the evidence contradicts as blocking, so the
  `claim_evidence` check fails, which is a critical blocker through `approvalBlockers`; every path above refuses it
  with no further change (tested in `tests/publishing-approval-integrity.test.ts`).
- **Not done here.** The two publication systems (G-DUP-3, backlog row 25: optimization drafts check only their
  changes' error flags) stay as they are. `notePublicationAudit` stays best effort for records written after the act
  it describes (cancel, reject, verification), where refusing would undo nothing.
- **Rollback.** Revert the code and run `src/db/rollback/0110_publication_audit_strict.down.sql` (restores the 0107
  function; no rows change). Settings and approvals written meanwhile stay valid.
