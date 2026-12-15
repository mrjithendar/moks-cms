## Admin redesign: no new admin tabs (Phase 9 of the admin redesign, 2026-12-15)

- New `tests/admin-no-new-tabs.test.ts`: the owner's spec bans tabs anywhere in Admin. The six admin files that draw
  tabs today (Appearance menus, Media → Generate, the editor's editing mode, a run's transcript, content flow
  settings, SEO agent settings) are listed; no other admin page or component may add `role="tab"` or
  `role="tablist"`. An entry is taken off the list when its page is redone. The public Python practice pages are not
  admin and are left out.
- Commands: `npx vitest run tests/admin-no-new-tabs.test.ts` (2 passed), eslint on it.
