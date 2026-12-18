## Editorial's menu sub-items back (D-447, 2026-12-18)

The owner noticed something missing in the admin menu: Phase 03 (#580) had removed all of Editorial's sub-items. On
their "Bring them back", the Calendar's panels, Posts' Bulk SEO, Media's three tools and Editorial settings' sections
and Library pages are sub-entries again (`src/lib/admin-menu.ts`, `src/lib/admin-views.ts`, `src/app/admin/layout.tsx`).
Tests in `tests/admin-nav.test.tsx`, `tests/settings-area.test.tsx` and `tests/crew-jobs-admin.test.ts` updated;
`docs/ADMIN_MENU.md` and the user guide describe the menu.
