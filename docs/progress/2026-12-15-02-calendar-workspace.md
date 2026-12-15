## Calendar workspace (D-306, admin redesign phases 3–4, 2026-12-15)

- Read model: `src/lib/editorial/workspace.ts` (records, buckets, filters, counts, planner items, row details);
  `GET /api/admin/editorial/workspace` returns a page of it.
- Planner date change: `src/lib/editorial/move-date.ts`, `POST /api/admin/seo/calendar/[id]/date`.
- Page: `src/app/admin/(growth)/calendar/page.tsx` rewritten; components in `src/components/editorial/workspace/`
  (WeeklyPlanner, WorkspaceBulkBar, RunAutomationMenu, RecordDetails, PageHelpers, retry). Topics' row moved to
  `src/components/editorial/TopicItem.tsx` so the row details reuse it. `NeedsAttention` takes the list's own links.
- Links to an item now use `?open=c:<id>` (alerts, post files, Topics, This week, ranking card, writing poller).
- Docs: user guide (Editorial calendar), D-306.
- Tests: new `tests/editorial-workspace.test.ts`; calendar page tests updated.
- No database, migration or deployment change. Manual step after merge: none.
