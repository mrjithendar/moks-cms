## D-397 Calendar browser tests run at six widths in CI (KAN-167, 2026-12-16)

- **Why.** The admin must work from 375 to 1920 px without sideways scrolling and from the keyboard (Phase 03,
  KAN-145). Phase 15 recorded that no browser check had run: Playwright had two projects (375 and 1440 px), needed a
  locally installed Google Chrome and no workflow ran it, so a layout that overflowed at 768 or 1024 px, a long title
  that pushed the table wider than the screen, or a menu that trapped focus could ship unseen.
- **What changed.**
  1. `e2e/viewports.ts` holds the six widths (375, 390, 768, 1024, 1440, 1920). `playwright.config.ts` builds one
     project per width. The older specs still run on `mobile` (375) and `desktop` (1440) only, under the same names
     they branch on; the four new widths run only the Calendar spec. `E2E_CHANNEL=chromium` uses Playwright's own
     Chromium where Chrome isn't installed.
  2. `e2e/calendar-responsive.spec.ts`: the list at each width (no page-level or table-level sideways scroll, a 107
     character title with a long unbroken word stays on screen, one Calendar entry in the menu with no children); a
     row's details and the Run Automation menu opened, used and closed from the keyboard, with Escape returning focus;
     a written draft approved for publication from its details by the seeded admin. Each test saves a full-page
     screenshot per width.
  3. `scripts/e2e-seed.ts` adds the long-title item and one written draft per width at `content_validated`, stepped
     through the lifecycle in order. Seeding is idempotent (fingerprints) and the local worker stays off, so nothing
     moves the items during a run.
  4. `scripts/e2e-ci.sh` runs seed, fake services and `next start` on a throwaway PGlite and runs Playwright. It
     refuses to run with `DATABASE_URL` set or `APP_ENV=production`, and makes throwaway secrets when none are given.
  5. CI job `e2e` in `ci-moks-cms.yml` (GitHub-hosted runner, cached Chromium) runs the Calendar spec on every pull
     request and uploads screenshots, the HTML report, traces and server logs as artifact `e2e-calendar-<PR>-<attempt>`.
- **What the first runs found.** At 768 px, beside the 256 px menu, the Calendar list was 34 px wider than its box, so
  the list scrolled sideways inside it. Below 1024 px the Priority column now moves under the title with type,
  category, source and validation ("High priority"), and the scheduled date may wrap; from 1024 px the columns are as
  before. The spec also signed in for every test and met the sign-in limit (5 a minute); it now signs in once per
  width. The limit is unchanged.
- **Non-blocking first.** `scope` doesn't wait for `e2e`, so a failure shows on the PR without stopping a release.
  Making it required is an owner step: add `e2e (Calendar, six widths)` to the master ruleset once it has been green
  on a few PRs.
- **Safety.** Fake services only (Claude and IndexNow fakes on :3199), a local database, no production credentials,
  no secret in the job. Nothing is published to the site.
- **No migration.** Rollback: delete the `e2e` job (or revert the commit).
- **Tests.** `tests/e2e-browser-coverage.test.ts` (six widths, config built from them, seed and CI job wired, actions
  pinned, release not waiting on the job) fails on master and passes here. Browser results come only from the CI job.
