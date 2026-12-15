## Admin redesign guard tests (Phase 9 of the admin redesign, 2026-12-15)

Tests that hold the redesign (D-305 onwards) to what it must keep, added before the pages move so every later phase
runs against them.

- `tests/admin-legacy-addresses.test.ts`: every admin address that existed on master at 5e4efb3 (112 pages, dynamic
  ones with a sample value) still opens a page, the page itself or one that redirects to its new home. The owner
  approved the address changes on the condition that each old address redirects with its query string kept; an
  address leaves the list only with the owner's yes (AGENTS.md A6).
- `tests/admin-api-guards.test.ts`: every route under `/api/admin` outside seo, editorial and crewai (those three are
  checked in more detail by `tests/seo-intel-api.test.ts`), and any area the redesign adds, refuses a visitor who is
  not signed in and a reader account (401, 403 or 404; never an answer, a redirect or a crash).
- Files touched: the two tests and this entry. No app code changed.
- Commands: `npx vitest run tests/admin-legacy-addresses.test.ts tests/admin-api-guards.test.ts` (177 passed),
  `npx eslint` on the two files, `npm run typecheck`; the full suite and build run in CI.
- Open: tests for the new pages (Calendar workspace, Editorial Settings, Content Sources) follow as their pull requests
  merge.
