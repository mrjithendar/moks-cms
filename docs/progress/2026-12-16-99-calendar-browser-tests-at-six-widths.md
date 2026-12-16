## KAN-167: Calendar browser tests at six widths in CI (D-397, 2026-12-16)

D-397. Enterprise hardening requirement 22 (epic KAN-158). No migration.

- New: `e2e/viewports.ts`, `e2e/calendar-responsive.spec.ts`, `scripts/e2e-ci.sh`, `tests/e2e-browser-coverage.test.ts`.
- Changed: `playwright.config.ts` (one project per width), `scripts/e2e-seed.ts` (long-title item, one draft to approve
  per width), `.github/workflows/ci-moks-cms.yml` (job `e2e`, non-blocking), `package.json` (`e2e`, `e2e:ci`).
- Docs: `docs/seo/OPERATIONS.md` (E2E section), decision D-397, enterprise hardening tracker row 22.
- Local checks: seed on a fresh PGlite, `npm run build`, `scripts/e2e-ci.sh … --list` (seed, fakes and server start;
  18 tests listed). No browser runs in the sandbox, so browser results come from the CI job only.
- CI found the Calendar list 34 px wider than its box at 768 px: `src/app/admin/(growth)/calendar/page.tsx` moves
  Priority under the title and lets the date wrap below 1024 px.
- Open: making the job required is an owner step (master ruleset).
- Rollback: delete the `e2e` job or revert.
