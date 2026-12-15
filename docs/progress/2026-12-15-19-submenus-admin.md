# 2026-12-15 — Administration sub-items (D-316)

Owner's request: sub-menus across the admin, in one pull request.

- `src/lib/admin-menu.ts`: Administration entries regrouped with `parent` (Users & access, Payments, Backup & restore,
  System health, Python practice, Settings); header comment states the general rule for sub-entries.
- `src/app/admin/layout.tsx`: Python practice's Problems and Roles & topics are menu entries.
- `tests/admin-nav.test.tsx`: the sub-entry test covers every group; arrangement expectations updated.
- Docs: `docs/ADMIN_MENU.md`, `docs/seo/decisions/D-316-administration-sub-items.md`, user guide tour and Python
  practice guide.
- No migration, no new service, no address change.
