## Phase 12: publishing records keep the order they were written in

- **Problem:** `seo_publication_audit.created_at` used the column default `now()`, the start of the transaction. An
  approval and the publication written in the same transaction (an optimization draft's approve-and-publish, a
  calendar save that approves and publishes) got the same time, so the record views, ordered by time then a random
  id, could show "published" before "approved". It showed up as a test that failed now and then on CI
  (`tests/seo-v2-review.test.ts`, "records the approval and the publication …").
- **Fix (no migration):** every insert sets `created_at` from `nextAuditTime` in `src/lib/editorial/governance.ts`:
  `clock_timestamp()`, and at least 1 µs after the newest record of the same item or post. Existing records are not
  changed (the table is append-only).
- **Test:** `tests/publishing-governance.test.ts` "records written in one transaction keep the order they were
  written in": 40 records in five transactions come back in the order written, each with its own time. It failed
  before the fix.
- Also records the Phase 12 releases (#654, #656) in the tracker.
