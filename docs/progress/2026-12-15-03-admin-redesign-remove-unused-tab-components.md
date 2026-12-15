## Admin redesign: remove unused tab components (Phase 8 of the admin redesign, 2026-12-15)

- Removed `src/components/editorial/TabRow.tsx` (imported nowhere), `src/components/crewai/ConsoleNav.tsx` (imported
  only by its own test in `tests/crewai-catalog-ui.test.tsx`, removed with it) and `src/components/admin/openPreview.ts`
  (imported nowhere). The redesign bans tabs; none of these is drawn today, so nothing a person sees changes.
- New `docs/ADMIN_REDESIGN_CLEANUP.md`: what the redesign leaves to remove once each replacement merges, and the
  rules (old addresses become redirects; no feature removed for being absent from the menu; no migrations).
- Commands: `npx vitest run tests/crewai-catalog-ui.test.tsx`, eslint on the changed test, `npm run typecheck`;
  full suite and build in CI.
