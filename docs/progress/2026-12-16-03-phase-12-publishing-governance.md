## Phase 12: publishing governance (D-351, 2026-12-16)

One publishing policy over every way a calendar post goes live, with the Phase 01 backlog items G-SEC-1 (row 2) and
G-QC-4 (row 24) closed. Decision: `docs/seo/decisions/D-351-publishing-governance.md`.

- Git pushes skip the approval only with publish rights (an admin's `posts:write` key); a `posts:draft` push waits in
  Ready for review. Each push sets it again.
- A queued publish request approves the text as it was (`editorial_text_hash`, images ignored): a text edit withdraws
  it, and the publishing transaction checks it again with the row locked.
- `seo_publication_audit` (migration 0102): append-only governance records (approved, published, refused, withdrawn,
  verified, follow-ups, unpublished), each with the post version and content hash; approval and publication records
  commit with the act itself. A personal-data erasure may only replace who acted with "erased user" (the trigger
  refuses every other change); `lib/privacy/service.ts`, the inventory and `docs/PRIVACY.md` cover it.
- `governanceStatus()` maps the lifecycle to the ten statuses; the publication API returns it with the newest records.
- Tests: `tests/publishing-governance.test.ts` (18: status mapping, revision-bound approval, immutability, simultaneous
  publishes, stale approval, request binding, in-transaction refusal, Git rights incl. revocation, migration 0102 up /
  down / backfill, text hash), `tests/article-quality.test.ts` (Git with and without rights), `tests/backup-catalog.test.ts`,
  `tests/privacy.test.ts` (erasure anonymises the publishing record). Full local run: 3242 passed, 1 skipped; build passes.
- Migration 0102 is additive; existing Git items without a confirmable `posts:write` push now need one approval.
  Rollback: `src/db/rollback/0102_publishing_governance.down.sql`.
