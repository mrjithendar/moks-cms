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
| A time zone field of their own in the schedule and content flow forms (AI & automation → Flows) | Both read the site time zone, changed only in Appearance → General → Dates (`SiteTimeZone`); a schedule or flow saved in another zone keeps it, with a "Use the site's time zone" button, so no run moves by itself (`tests/site-time-zone-home.test.tsx`) | #541 |
| Typed model names: the alt text vision model (`MEDIA_ALT_TEXT_MODEL`) and the four AI visibility aliases as text boxes | A pick from the aliases LiteLLM lists (`AliasPicker`), as every other model choice; a saved alias LiteLLM no longer lists is kept and marked; no model keys in moks-cms | #543 |
| The two recipient lists (report recipients, draft digest recipients) as fields of Editorial Settings → Reports and AI & drafts | One form in Settings → Email & notifications → Sender & notifications; Editorial Settings shows them read only with a link and keeps the on/off switches, and saving an Editorial area keeps the stored lists (`MOVED_FIELDS`, `tests/notification-recipients-home.test.tsx`); saved lists unchanged | #540 |
| Pointers to the old "Settings → Data sources" page (DataForSEO budget and switch, X topic spikes, PageSpeed) in page text, error messages and the user guide | Settings → Integrations → DataForSEO, Search Console & GA4, and Editorial Settings → X topic spikes; `tests/settings-pointers.test.ts` keeps them out | #539 |
| Menu entries for pages that are views of one entry (D-312): Content audit, Page insights (Site audit); Search performance, Visitor analytics, Content analytics (Reports); Categories, Import & export, ML models, Article index (AI settings); and the merged Workflows and CrewAI reports | Each page is one select away on its entry, which the menu marks as current while it is open (`MENU_HOMES`); `/admin/crewai/workflows` redirects to Flows' Editorial workflows section and `/admin/crewai/reports` to Reports, query kept (`src/lib/legacy-ai-addresses.ts`) | #537 |
| Topics, Pipeline and Results as pages of their own (`/admin/calendar/topics`, `/pipeline`, `/results`), and the components only they used: `StuckItemsBanner`, `TopicBulkBar`, `TopicStatusSelect`, `TOPIC_SORTS` | Sections of `/admin/calendar` (D-313); the old addresses redirect there keeping their filters (#535), tested in `tests/editorial-legacy-calendar-addresses.test.ts` | #535, #536 |
| The Discovery funnel, review queue and Promotion pages (`/admin/calendar/discovery`, `/admin/review`, `/admin/promotion`), the quality report page (`/admin/calendar/pipeline/[id]`), the Calendar view picker and `lib/calendar-views.ts` | Sections and row details of `/admin/calendar` with dropdown filters (D-314); the old addresses redirect keeping their filters. Since D-315 Discovery, Review queue, Results and Promotion are Calendar sub-pages again at those addresses (the owner's request), and the planner is `/admin/calendar/planner` | #538, this one |
| `src/components/editorial/TabRow.tsx` | Tab row; imported nowhere (the spec bans tabs) | #527 |
| `src/components/crewai/ConsoleNav.tsx` and its test | Console tabs; imported only by its test | #527 |
| `src/components/admin/openPreview.ts` | Preview helper; imported nowhere | #527 |
| `src/components/editorial/SettingsPanels.tsx` | D-211's per-area panel column; imported nowhere once Editorial settings became one page (D-310) | #531 |
| `settingsGroupMeta` (`settings-areas.ts`), `SUMMARISED_SECTIONS` (`settings-summaries.ts`), `editorialSettingsSaved` (`editorial/settings.ts`) | Exported, used nowhere | #531 |
| The Ctrl+K palette's own page list `SEO_GROUPS` and `SEO_SECTIONS` (`src/components/seo/sections.ts`), and the unused `SeoIcon` | The palette lists the menu the person sees and every settings section (`src/lib/admin-palette.ts`), so it cannot fall behind the menu | #534 |
| The connected-calendar form and its app password in Editorial settings | Integrations → Connected calendars; Editorial settings shows the calendar in use and links there; saved connections unchanged | #532 |
| `ThisWeek`, `AutomationOverview`, `CalendarBulkBar`, `CalendarItemCard` | The Calendar workspace: count line, planner, one list with row details and a bulk bar (D-306) | #530 |
| The ten separate Editorial settings areas, each setting shown once | One page of sections at the same address (D-310) | #529 |
| The accordion's own `GROUPS` (`AdminNav.tsx`), `MENU_CHILDREN` and the third Settings level, the old `docs/ADMIN_MENU.md` | One five-group menu (D-305) | #524 |

## Waiting on another phase

| What | Replaced by | Remove when |
|---|---|---|
| `/admin/review/[draftId]` (one draft's review and approval page) | Stays its own page: the spec allows a focused page for one operation, and the MCP `review_url` and notifications link to it (D-314) | Not planned |
| Tab-style navigation: Review queue tabs, Promotion tabs, the side lists in Admin settings, the SEO workspace and Appearance (`WorkspaceNav`, `SettingsSections` side lists) | Expandable sections and dropdown filters (Phases 2, 4, 6 and 7) | Each page's own phase merged |
| The duplicate settings still left (the three ways into Appearance: the menu entry, Settings → Appearance and its links; all open the one Appearance editor) | One home each (Phase 1 plan, "Duplicate settings found") | The phase that moves each one merged; the old field is then removed, not hidden |
| Tests that pin the old menu: `admin-nav`, `user-guide`, `content-settings`, `settings-reorg`, `seo-workspace`, `e2e/news-desk.spec.ts` (out of date) | Updated alongside each phase | Each phase |
| `CalendarWritingPoller` step labels (out of date; its link now opens the item with `?open=`, #530) | Phase 4's stage map | Phase 4 merged |

## Kept on purpose

- `src/lib/content/links.ts`: used only by tests, on purpose (the broken-link check runs in `npm test`).
- Comments settings, title templates, the Search Console and GA4 properties and the knowledge base settings, listed as
  duplicates in the Phase 1 plan: each already had one editable home (Appearance → General, Appearance → SEO, Settings →
  Integrations → Search Console & GA4, Settings → AI & SEO → Hybrid RAG); the other places are read-only overviews or
  status pages. `tests/settings-one-home-checked.test.tsx` keeps it that way.
