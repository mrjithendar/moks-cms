## Lab settings page in the admin menu (D-436, KAN-188, 2026-12-17)

- The Lab switches, limits and publishing (D-435) were at the bottom of AI settings with no menu entry, so the owner
  could not find them. They now have a page of their own: AI & automation → AI settings → Lab settings
  (`/admin/settings/ai-seo/lab`), with the read-only Lab section (and MOKS-Labs branding) under them.
- Menu entry in `src/app/admin/layout.tsx` and `src/lib/admin-menu.ts`; heading and page in `src/lib/settings-areas.ts`.
- Tests updated: admin-submenus-ai, settings-area, lab-settings.
