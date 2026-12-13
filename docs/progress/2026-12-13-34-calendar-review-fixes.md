## Content calendar review fixes (D-218, KAN-104, 2026-12-13)

- `src/lib/seo-intel/calendar.ts` `syncPublished`: dropped items stay dropped; stale `new_article` drafts closed
  (`PUBLISHED_ELSEWHERE`).
- Review queue without trashed posts: `src/lib/seo-intel/drafts.ts` (open list), `src/lib/admin-bar-server.ts`,
  `src/components/seo/merged/shell-data.ts`, `src/lib/seo-intel/overview-v2.ts`.
- Restore for Removed topics: `src/lib/editorial/ranking.ts` `decideTopic`, Topics page button.
- `src/components/seo/CalendarBulkBar.tsx`: one request at a time, honest message on 429.
- `src/lib/editorial/topic-lifecycle.ts`: `firstSeenDay` in the editorial time zone.
- Tests: `tests/editorial-calendar-gaps.test.ts`; full suite 2646 passed (Node 26).
