import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_SPEC_PROJECTS, approveTitle, LONG_TITLE, VIEWPORTS } from "../e2e/viewports";

/**
 * KAN-167: the browser tests cover the six widths the admin must fit (375 to 1920 px) and CI runs them. Before this,
 * playwright.config.ts had two projects (1440 and 375 px) and no workflow ran a browser, so a layout that scrolled
 * sideways at 768 or 1024 px could ship unseen. These checks read the files, so they run without a browser.
 */
const workflow = readFileSync(".github/workflows/ci-moks-cms.yml", "utf8");
const config = readFileSync("playwright.config.ts", "utf8");

/** The text of one job in the workflow (from its key to the next job's key). */
function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name} exists`).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("browser test widths", () => {
  it("has a project for each of the six widths, 375 to 1920 px", () => {
    expect(VIEWPORTS.map((v) => v.width)).toEqual([375, 390, 768, 1024, 1440, 1920]);
    expect(new Set(VIEWPORTS.map((v) => v.name)).size).toBe(VIEWPORTS.length);
    // The older specs branch on these two names.
    expect(ALL_SPEC_PROJECTS).toEqual(["mobile", "desktop"]);
    expect(VIEWPORTS.find((v) => v.name === "mobile")!.width).toBe(375);
    expect(VIEWPORTS.find((v) => v.name === "desktop")!.width).toBe(1440);
  });

  it("the Playwright config builds its projects from those widths", () => {
    expect(config).toMatch(/projects:\s*VIEWPORTS\.map\(/);
    expect(config).toContain("viewport: { width: v.width, height: v.height }");
  });

  it("the seeded long title fits the post title limit and each width has its own item to approve", () => {
    expect(LONG_TITLE.length).toBeLessThanOrEqual(110);
    expect(LONG_TITLE).toMatch(/\S{40,}/); // a long unbroken word, the overflow case
    expect(new Set(VIEWPORTS.map((v) => approveTitle(v.name))).size).toBe(VIEWPORTS.length);
    const seed = readFileSync("scripts/e2e-seed.ts", "utf8");
    expect(seed).toContain("approveTitle(v.name)");
    expect(seed).toContain("LONG_TITLE");
  });
});

describe("CI runs the browser tests", () => {
  it("job e2e runs the Calendar spec in a browser on pull requests and uploads screenshots", () => {
    const e2e = job("e2e");
    expect(e2e).toContain("github.event_name == 'pull_request'");
    expect(e2e).toContain("npx playwright install --with-deps chromium");
    expect(e2e).toContain("E2E_CHANNEL: chromium");
    expect(e2e).toContain("scripts/e2e-ci.sh e2e/calendar-responsive.spec.ts");
    expect(e2e).toContain("e2e-screenshots/");
    // Every action pinned to a commit.
    for (const uses of e2e.match(/uses: \S+/g) ?? []) expect(uses).toMatch(/@[0-9a-f]{40}$/);
  });

  it("no release waits for it and it holds no secret", () => {
    expect(job("scope")).not.toMatch(/\be2e\b/);
    expect(job("e2e")).not.toContain("secrets.");
  });
});
