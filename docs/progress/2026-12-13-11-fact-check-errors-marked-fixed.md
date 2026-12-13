## Fact-check errors can be marked fixed (D-198, KAN-36, 2026-12-13)

- `src/lib/editorial/draft-flags.ts` (new): `blockingFlag`, `resolveDraftFlag`, `sameNote`.
- `POST /api/admin/posts/{id}/draft-flags` (new, admins): `{message}` or `{incomplete: true}`.
- `src/app/admin/posts/[id]/CrewNotes.tsx` (new): the editor's AI draft notes with Mark fixed.
- Counters skip resolved flags: `eligibility.ts`, `pipeline.ts` (readySelect), `seo-intel/calendar-schedule.ts`,
  `quality/facts.ts` + `checks.ts`, `components/seo/NewArticleReview.tsx`; `handoff.ts crewNotesForPost` returns them.
- Migration `0088_resolved_draft_flags.sql` + rollback.
- Tests: `tests/editorial-draft-flags.test.ts` (edit alone stays failed, Mark fixed passes it, copies and Incomplete,
  refusals, Schedule, the migration's corrections).
- Manual steps: none. After release: Terraform & IaC passes once its "Incomplete" is checked and marked fixed; CI/CD
  needs its invented `autoscalingrunnerset` output replaced or removed, then Mark fixed.
