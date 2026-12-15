## Admin redesign clean-up: the old Topics, Pipeline and Results views (Phase 8, 2026-12-15)

- Topics, Pipeline and Results became sections of `/admin/calendar` in #535 (D-313), and their page files became
  redirects. The components only those pages used are removed: `src/components/editorial/StuckItemsBanner.tsx`,
  `TopicBulkBar.tsx`, `TopicStatusSelect.tsx`, and the unused `TOPIC_SORTS` labels in `lib/editorial/topic-lifecycle.ts`
  (the `TopicSort` type stays; the old addresses still read it). Everything the Calendar page still uses is kept.
- The redirects stay. New `tests/editorial-legacy-calendar-addresses.test.ts`: every old Topics filter opens the Calendar
  list with a status and validation the list understands (not its default), search, source, category and sort carry
  over, old Results filters come back unchanged through the Results section's own keys with the section open, every old
  Pipeline group maps to a valid status, and the three page files redirect to those addresses.
- `src/lib/calendar-views.ts` comment brought up to date; `docs/ADMIN_REDESIGN_CLEANUP.md` moves these views to Removed.
  `/admin/calendar/discovery` and the quality review page (`/pipeline/[id]`) are still pages of their own.
- No address, setting, database, migration or deployment change. Manual step after merge: none.
