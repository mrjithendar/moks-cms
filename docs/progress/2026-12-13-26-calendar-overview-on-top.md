## Calendar: automation overview, needs attention and this week on top (D-212, KAN-61, 2026-12-13)

KAN-61 with its subtasks KAN-68 (overview), KAN-69 (needs attention), KAN-70 (this week, quick actions) and KAN-71
(checks), in one pull request.

- `src/app/admin/(growth)/calendar/page.tsx`: the top of the page is the automation overview, Needs attention, This
  week and Quick actions; the old banners and the "Calendar" section are gone; the rest is unchanged. `?days=30`
  picks the overview's window and is kept by the filters.
- New `src/components/editorial/NeedsAttention.tsx` (`attentionRows` is pure) and `ThisWeek.tsx` (This week, Quick
  actions); `AutomationOverview.tsx` links every number and shows the policy and Pause; `AutomationBanner.tsx` removed.
- `src/app/admin/(growth)/calendar/pipeline/page.tsx`: overview replaced by a link to the Calendar's; group ids for
  links.
- Docs: `docs/seo/decisions/D-212-calendar-overview-on-top.md`.
- Tests: `tests/calendar-overview.test.ts` (new: rows per kind and order, nothing drawn when nothing is due, the
  stuck row needs the threshold, the page's order and links, the window kept by the filters);
  `tests/editorial-views.test.ts` (Pipeline links to the overview and has the group ids).
- Run locally: full vitest at 2 workers 2594 passed, 1 failed (`site-files`, which needs SITE_CONFIG_DIR unset: 5/5
  pass that way); `tsc` and `eslint` clean; `npm run docs:check` OK. Layout: production build + PGlite seed (admin and
  nine calendar items: dated, past, failed, ready for review), /admin/calendar, /admin/calendar?days=30 and
  /admin/calendar/pipeline at 1440/1280/1024/768/390/320: no sideways scroll, nothing past the right edge.
- No migration, no setting, no crewconfig change.
