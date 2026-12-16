## Phase 12: resilience tests for publishing

- **What:** tests only, no code change. `tests/editorial-publication.test.ts` "Phase 12 resilience" covers the
  spec's remaining cases:
  - **Time zones:** nothing published 1 ms before the scheduled instant, published at it; an Asia/Kolkata time just
    after midnight publishes on the previous UTC day; around a daylight-saving change (America/New_York) a skipped
    hour and a repeated hour each resolve to one instant and publish once.
  - **Changed scheduling:** a time moved later or earlier after approval publishes once at the new time and keeps the
    approval; turning the approval requirement on after scheduling holds an unapproved post at its time.
  - **Provider failures:** a live page that cannot be reached is retried, alerts once after the last try and is never
    published again; a failing follow-up is recorded, retried by the sweep without a new version, and finished once
    the failure is gone.
  - **Duplicate callbacks:** a claim after publication and the same live-check callback twice change nothing; a
    rollback sent twice rolls back once.
  - **Interrupted execution:** a rollback that fails inside its transaction leaves no version, approval, revision or
    record and goes through on retry; a live check left pending is taken up again by the sweep.
- **Result:** 67 editorial publication tests pass. D-354 has the rules these tests hold to.
