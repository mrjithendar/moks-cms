## Phase 12 follow-up: drafts and corrections in the publishing record (D-354, 2026-12-16)

Closes Phase 01 backlog row 25 and the Phase 15 review's second-publish-path finding: changes to live posts
(optimization drafts, rule-made links drafts, Phase 13 maintenance corrections) leave the same append-only records as
calendar publishing. Decision: `docs/seo/decisions/D-354-publishing-governance.md` (section "Optimization drafts and
corrections").

- Migration 0107: `seo_publication_audit.draft_id`, a record names a calendar item or a draft and its post,
  `rolled_back` event, `created_at` default `clock_timestamp()`, and a stricter trigger (an erasure may only replace
  who acted with "erased user"; nothing else may change).
- `lib/seo-intel/publish.ts`: `approved` on approval, `published` and `rolled_back` inside the `updatePost`
  transaction (new `inTransaction` hook in `lib/posts.ts`), `verified` / `verification_failed` after the check.
  Approving and rolling back a draft take a person; API keys and the automation account are refused.
- Tests: `tests/seo-v2-review.test.ts` (5 new: records with version and hash, correction source `maintenance`,
  scheduled approval, refused actors, a refused record stops the publish), `tests/publishing-governance.test.ts`
  (stricter erasure rule, migration 0107 up / down / up).
- Rollback: `src/db/rollback/0107_publication_audit_drafts.down.sql`; it keeps the draft and `rolled_back` records
  in `seo_publication_audit_0107_archive` before removing them from the live table.
