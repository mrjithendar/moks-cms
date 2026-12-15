## D-332 Admin: settings and run options open in place, the last tabs go, filters fold, a save bar follows you (UI plan phase 1b, 2026-12-15)

**Asked.** The owner approved the site-wide UI and UX plan and asked for phase 1b on top of phase 1a (D-331): open
things in place instead of on top of the page, remove the last tabs, fold filters on a phone, keep Save in reach,
fold long row actions and shorten page headers. "You go with your recommendations."

**Found.** Below desktop width the post and page editors' Settings covered the whole screen. Run with parameters,
Re-run with changed inputs, schedules and content sources opened dialogs or popovers away from the item tapped, and
the content-audit number popovers closed when a phone scrolled. The scheduled-job editor, the run transcript, the
block editor and Appearance → Navigation still used role="tablist", and SettingsForm kept tab code that no page
reached. Filter bars took a phone's first screen. Save sat at the end of long settings forms. The posts list put
four small links in each row. Headers used three breadcrumb styles and some carried a paragraph of detail.

**Done.**

- New `InlinePanel` opens under the item tapped (focus moves to it, Esc or Close shuts it). Used by Run with
  parameters, Re-run with changed inputs (Re-run and Re-run with changed inputs are now two buttons), New schedule and
  a schedule's Edit (a second table row), and Add source and a source's Edit. The content-audit `Popover` opens in
  place under its number below 640px.
- Post and page editors: no overlay. A "Settings ↓" link jumps to the settings, which sit below the body below
  1280px. The post's panels are grouped into Publishing, SEO, Media and Advanced.
- No tabs: the scheduled-job editor is stacked sections, the run transcript and Appearance → Navigation use a select
  (Show, Menu to edit), the block editor has one Markdown toggle (aria-pressed), and SettingsForm renders all areas
  stacked. `tests/admin-no-new-tabs.test.ts` now allows no admin tabs at all.
- New `FilterFold`: below 640px a "Filters (n active)" button opens the filters in place; active filters show as
  removable chips (40px). Used on Posts, Media, Audit logs, Keywords and Content gaps. Comments has one search box
  and is not folded.
- New `SaveBar`: when a form has unsaved changes and its Save is out of view, a bar with "Unsaved changes" and Save
  stays at the bottom of the screen; leaving asks first. Used by Settings groups and the eight Editorial settings
  cards. Appearance's draft bar is at the bottom on a phone and sticky at the top from 640px.
- New `RowActions`: on a phone a posts row with three or more actions shows one More button that opens them in place
  (44px rows); from 640px the links stay in a line.
- `AdminHeader` takes `about` (a "How this works" details) and uses one `Breadcrumbs` style everywhere. Shorter
  headers on the CrewAI console, Flows, Backlinks, Internal links and Reports.

**Not done here.** The pages list keeps its row links; phases 3 and 5 of the plan are separate work. No setting and
no migration.
