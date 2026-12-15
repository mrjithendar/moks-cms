# Admin redesign: clean-up inventory (Phases 8 and 9)

What the admin redesign (D-305 onwards; Phase 1 plan approved by the owner on 2026-12-15) leaves to remove once the
pages that replace it are on master, and the rule for each. Nothing here is removed before its replacement merges.

## Rules

- An old admin address is never deleted outright: it becomes a page that calls `redirect()` to its new home with the
  query string kept. `tests/admin-legacy-addresses.test.ts` fails otherwise. Dropping an address needs the owner's yes.
- Code is removed only when nothing imports it (`src`, `tests`, `seo-agent`, `scripts`).
- No feature is removed for being absent from the new menu. Payments, Invoices, Messages, Bookings, Python practice,
  Redirects and the User manual stay (owner, 15 Dec: Payments, Invoices and Python practice under Administration,
  Redirects under SEO Intelligence, the User manual under Overview, Messages and Bookings under Editorial).
- No database migration in a clean-up pull request.

## Removed

| What | Why | Pull request |
|---|---|---|
| `src/components/editorial/TabRow.tsx` | Tab row; imported nowhere (the spec bans tabs) | this one |
| `src/components/crewai/ConsoleNav.tsx` and its test | Console tabs; imported only by its test | this one |
| `src/components/admin/openPreview.ts` | Preview helper; imported nowhere | this one |

## Waiting on another phase

| What | Replaced by | Remove when |
|---|---|---|
| The four menu lists: the layout's item list (`src/app/admin/layout.tsx`), `MENU_PLACES` and `MENU_CHILDREN` (`src/lib/admin-menu.ts`), the accordion `GROUPS` (`src/components/admin/AdminNav.tsx`), the Ctrl+K list `SEO_GROUPS` (`src/components/seo/sections.ts`, has stale links) | One menu list in `src/lib/admin-menu.ts` (Phase 2, PR #524) | Phase 2 merged and the palette, top bar and docs read the one list |
| `docs/ADMIN_MENU.md` describing the old menu | Phase 2's rewrite | Phase 2 merged |
| Calendar child pages: `/admin/calendar/topics`, `/discovery`, `/pipeline`, `/pipeline/[id]`, `/results` | Sections of `/admin/calendar` (Phases 3 and 4) | Their content is on `/admin/calendar`: the page files become redirects keeping filters |
| `/admin/review`, `/admin/review/[draftId]` (articles and news) and `/admin/promotion` | Awaiting Review filter, approval in row details, Promotion stage and row action (Phase 4) | Same: redirects with filters |
| `/admin/calendar/settings`, `/admin/calendar/connect` | Editorial Settings (Phase 6) | Editorial Settings merged |
| Tab-style navigation: Review queue tabs, Promotion tabs, the side lists in Admin settings, the SEO workspace and Appearance (`WorkspaceNav`, `SettingsSections` side lists) | Expandable sections and dropdown filters (Phases 2, 4, 6 and 7) | Each page's own phase merged |
| `/admin/crewai/workflows` beside `/admin/crewai/flows` | AI and Automation → Flows (Phase 7) | Phase 7 merged |
| `/admin/reports` and `/admin/crewai/reports` | One Reports page (Phase 7) | Phase 7 merged |
| The eleven duplicate settings (time zone, publishing slots and daily limits, notification recipients, model choices, Search Console and Analytics connection, DataForSEO, comments settings, title templates, the three ways into Appearance, reports, knowledge base and retrieval settings) | One home each (Phase 1 plan, "Duplicate settings found") | The phase that moves each one merged; the old field is then removed, not hidden |
| Tests that pin the old menu: `admin-nav`, `user-guide`, `settings-area`, `content-settings`, `settings-reorg`, `seo-workspace`, `integrations-directory`, `e2e/news-desk.spec.ts` (out of date) | Updated alongside each phase | Each phase |
| `CalendarWritingPoller` step labels (out of date) | Phase 4's stage map | Phase 4 merged |

## Kept on purpose

- `src/lib/content/links.ts`: used only by tests, on purpose (the broken-link check runs in `npm test`).
- `src/lib/seo-intel/performance/reports.ts`: used only by tests until a Reports page reads it (Phase 7).
