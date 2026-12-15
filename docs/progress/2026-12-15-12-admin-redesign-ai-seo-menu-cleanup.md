## Admin redesign clean-up: the SEO and AI menu after D-312 (Phase 8, 2026-12-15)

- D-312 (#533) made several SEO intelligence and AI & automation pages views of one entry and left their menu entries
  and two redirects to this phase. Menu entries removed (`src/app/admin/layout.tsx`, `MENU_PLACES`): Content audit and
  Page insights (views of Site audit); Search performance, Visitor analytics and Content analytics (views of Reports);
  Categories, Import & export, ML models and Article index (views of AI settings); Workflows and CrewAI reports (merged).
  Every one of those pages keeps its address and its entry's select.
- `MENU_HOMES` lists each with its entry, so the menu marks the entry as current while the page is open; a home now beats
  a shorter link that only contains the address (the console's Overview no longer lights up on its AI settings views).
  `lib/modules.ts` uses the same homes, so these pages keep the SEO agent's set-up notice and a pinned one is hidden with
  its module.
- Redirects, query kept (`src/lib/legacy-ai-addresses.ts`): `/admin/crewai/workflows` → `/admin/crewai/flows#editorial-workflows`,
  `/admin/crewai/reports` → `/admin/reports` (same filters). New report and a report's own page stay where they are.
- Tests: new `tests/admin-merged-ai-seo-pages.test.ts`; `admin-nav`, `crew-jobs-admin` and `editorial-admin` (the board
  is rendered as Flows draws it) updated. User guide, `docs/ADMIN_MENU.md` and `docs/ADMIN_REDESIGN_CLEANUP.md` updated.
- No setting, database, migration or deployment change. Manual step after merge: none.
