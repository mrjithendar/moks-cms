import { defineConfig, devices } from "@playwright/test";
import { ALL_SPEC_PROJECTS, VIEWPORTS } from "./e2e/viewports";

/**
 * End-to-end tests (Playwright). They run against an already running site (E2E_BASE_URL, default
 * http://localhost:3100) started from a production build with a throwaway local database — see docs/seo/OPERATIONS.md
 * "E2E". Not part of `npm test` (Vitest); run with `npm run e2e`.
 *
 * Browser: the installed Google Chrome (channel "chrome") by default, so a workstation needs no download. CI sets
 * E2E_CHANNEL=chromium and installs Playwright's own Chromium (job `e2e` in .github/workflows/ci-moks-cms.yml, KAN-167).
 *
 * Projects: one per width in e2e/viewports.ts (375, 390, 768, 1024, 1440, 1920 px). "mobile" (375) and "desktop"
 * (1440) run every spec, as before; the four widths between them run the Calendar spec only.
 */
const channel = process.env.E2E_CHANNEL || "chrome";
const CALENDAR_SPEC = /calendar-responsive\.spec\.ts$/;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]] : [["list"]],
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3100", channel, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: VIEWPORTS.map((v) => ({
    name: v.name,
    ...(ALL_SPEC_PROJECTS.includes(v.name) ? {} : { testMatch: CALENDAR_SPEC }),
    use: {
      ...(v.touch ? devices["Pixel 7"] : devices["Desktop Chrome"]),
      channel,
      viewport: { width: v.width, height: v.height },
    },
  })),
});
