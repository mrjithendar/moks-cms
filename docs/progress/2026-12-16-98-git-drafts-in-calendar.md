## Every Git draft in the calendar with source git (D-366, 2026-12-16)

- `src/lib/editorial/git-import.ts`: `parkGitItem`, `isParkedGitItem`, `prepareParkedGitItem`, `GIT_PARKED`.
- `src/lib/post-files.ts` `pushPostFile`: a changed draft with no calendar item, or a parked Git item, enters the calendar.
- `src/lib/bundled-posts.ts`: the content sync parks each draft it creates.
- `src/app/api/admin/seo/calendar/[id]/git-prepare/route.ts`, `CalendarActions.tsx`, `RecordDetails.tsx`: Add images and check.
- Migration `0108_git_drafts_in_calendar.sql` (rollback `src/db/rollback/0108_git_drafts_in_calendar.down.sql`).
- User guide: the editorial pipeline entry.
- Tests: `tests/editorial-git-parked.test.ts`, `tests/migration-0108.test.ts`, `tests/pages-media.test.ts`.
