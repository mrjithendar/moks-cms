## Admin sub-items in every group, in one pull request (D-316 to D-321, 2026-12-15)

The owner asked for sub-menus across the admin in one pull request, then for sub-items that open and fold.

- D-316 Administration, D-317 AI & automation, D-318 SEO intelligence, D-319 Editorial, D-320 Overview: each group's
  entries get their pages as sub-items (see `docs/ADMIN_MENU.md`).
- D-321: an arrow button beside every entry with sub-items opens and folds them; the choice is remembered.
- Checks: lint (warnings only, existing), typecheck, full vitest suite.
