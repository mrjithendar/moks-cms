## Calendar views: automation overview, pipeline board and topic discovery history (2026-12-04, D-155)

- **What changed.**
  - Editorial calendar now has three tabs: Calendar, Pipeline and Topics.
  - Pipeline shows the automation overview (last 7 or 30 days: discovery, selection, articles, images, scheduled,
    published, failures) and every item grouped by where it is, each with its run, images, score and recent history.
    Actions: Generate again, Retry images, Cancel, Preview / edit.
  - Topics shows the discovery runs and every topic by status, with Select, Reject and Restore.
- **Files.**
  - Library: `src/lib/editorial/overview.ts`, `src/lib/editorial/discovery.ts` (explanation on candidates).
  - API: `src/app/api/admin/editorial/items/[id]/route.ts`.
  - Pages: `src/app/admin/(growth)/calendar/{page.tsx,pipeline/page.tsx,topics/page.tsx}`.
  - Components: `src/components/editorial/{CalendarViews,AutomationOverview}.tsx`.
  - Guide: `src/lib/user-guide.ts`.
  - Tests: `tests/editorial-views.test.ts`.
- **Verification.**
  - `npm run typecheck`, `npx eslint` on the changed files.
  - `npx vitest run tests/editorial-views.test.ts tests/user-guide.test.ts tests/editorial-*.test.ts`.
