import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { ADMIN, noHorizontalScroll } from "./helpers";
import { approveTitle, LONG_TITLE } from "./viewports";

/**
 * The Calendar at every width in e2e/viewports.ts (KAN-167): the list, a row's details and the approve flow, every
 * expandable panel and the old sub-page addresses, and Editorial settings with its search (Phase 03, D-342), with no
 * sideways scroll, nothing drawn past the screen's edge, and the page usable from the keyboard. Each width approves
 * its own seeded item (scripts/e2e-seed.ts), so the projects can run in any order. Runs against the seeded local
 * instance only (fake services, a throwaway PGlite database): nothing here touches production.
 *
 * Screenshots go to E2E_SHOT_DIR (CI uploads them as an artifact) or the test's own output folder.
 */
test.skip(!process.env.E2E_ADMIN_PASSWORD, "E2E environment not configured");

async function shot(page: Page, name: string) {
  const info = test.info();
  const file = process.env.E2E_SHOT_DIR ? `${process.env.E2E_SHOT_DIR}/calendar-${name}-${info.project.name}.png` : info.outputPath(`calendar-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await info.attach(`calendar-${name}`, { path: file, contentType: "image/png" });
}

/** The element's box lies within the screen's width (it is neither cut off nor pushing the page sideways). */
async function withinScreen(page: Page, el: Locator, what: string) {
  const width = page.viewportSize()!.width;
  const box = await el.boundingBox();
  expect(box, `${what} is drawn`).not.toBeNull();
  expect(box!.x, `${what} starts on screen`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${what} ends on screen (${width}px wide)`).toBeLessThanOrEqual(width + 1);
}

const detailsLink = (page: Page, title: string) => page.getByRole("link", { name: `Open the details of “${title}”`, exact: true });

/**
 * Sign in once per worker and reuse the session cookies. Better Auth allows 5 email sign-ins a minute per client
 * (src/lib/auth-policy.ts), and 18 tests signing in each time hit that limit; the limit itself is left as it is. When a
 * sign-in still meets it (a new worker per width), wait as long as the server says and try once more.
 */
let session: Awaited<ReturnType<BrowserContext["cookies"]>> | null = null;

async function signInOnce(page: Page) {
  if (!session) {
    const base = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3100").origin;
    for (let attempt = 1; ; attempt++) {
      const res = await page.request.post("/api/auth/sign-in/email", {
        headers: { Origin: base, "x-captcha-response": "XXXX.DUMMY.TOKEN.XXXX" },
        data: { email: ADMIN.email, password: ADMIN.password },
      });
      if (res.status() === 429 && attempt < 3) {
        const seconds = Number(res.headers()["x-retry-after"] ?? res.headers()["retry-after"] ?? 60) || 60;
        test.info().setTimeout(test.info().timeout + (seconds + 5) * 1000);
        await page.waitForTimeout((seconds + 1) * 1000);
        continue;
      }
      expect(res.status(), `sign-in failed: ${await res.text()}`).toBe(200);
      break;
    }
    session = await page.context().cookies();
  } else {
    await page.context().addCookies(session);
  }
  await page.goto("/admin");
  await page.waitForURL((u) => u.pathname.startsWith("/admin"), { timeout: 30_000 });
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await signInOnce(page);
});

test("list: every width fits the screen, long titles wrap", async ({ page }) => {
  await page.goto("/admin/calendar");
  await expect(page.getByRole("heading", { level: 1, name: "Editorial Calendar" })).toBeVisible();
  const list = page.locator("#calendar-list");
  await expect(list).toBeVisible();
  await noHorizontalScroll(page);

  // The long title (a 60-character word inside) wraps within its row instead of widening it.
  const title = list.getByRole("link", { name: LONG_TITLE, exact: true });
  await expect(title).toBeVisible();
  await withinScreen(page, title, "the long title");
  await withinScreen(page, detailsLink(page, LONG_TITLE), "the long title's Details link");
  // The list box itself does not scroll sideways either (a table wider than its box would).
  const listBox = page.locator("[data-list-box]");
  const { inner, columns } = await listBox.evaluate((el) => {
    const scroller = el.querySelector<HTMLElement>(".overflow-x-auto");
    // The drawn column widths go into the failure message, so a report shows which column is too wide.
    const columns = [...el.querySelectorAll<HTMLElement>("thead th")].filter((th) => th.offsetWidth > 0).map((th) => `${th.textContent?.trim() || "select"} ${th.offsetWidth}px`);
    return { inner: scroller ? scroller.scrollWidth - scroller.clientWidth : 0, columns: `${columns.join(", ")} in ${scroller?.clientWidth ?? 0}px` };
  });
  expect(inner, `the list scrolls sideways inside its box (${columns})`).toBeLessThanOrEqual(1);

  // One Calendar entry in the admin menu, with its five panel links under it (D-448).
  const nav = page.locator("#admin-nav");
  expect(await nav.locator('a[href="/admin/calendar"]').count(), "one Calendar entry in the menu").toBe(1);
  // Editorial settings (/admin/calendar/settings) is a sibling entry of its own, not one of Calendar's sub-items.
  expect(await nav.locator('[data-nav-under="/admin/calendar"]').count(), "Calendar's five panel links in the menu").toBe(5);
  expect(await nav.locator('[data-nav-under="/admin/calendar"][href^="/admin/calendar/settings"]').count(), "Editorial settings is not under Calendar").toBe(0);

  await shot(page, "list");
});

test("keyboard: open a row's details and the Run Automation menu without a mouse", async ({ page }) => {
  await page.goto("/admin/calendar");
  const title = page.locator("#calendar-list").getByRole("link", { name: LONG_TITLE, exact: true });
  await title.focus();
  await expect(title).toBeFocused();
  // The next stop after a row's title is that row's Details link (hidden columns hold nothing focusable).
  await page.keyboard.press("Tab");
  const details = detailsLink(page, LONG_TITLE);
  await expect(details).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/[?&]open=/);
  await expect(page.locator("[data-details]")).toBeVisible();
  await expect(page.getByRole("link", { name: `Close the details of “${LONG_TITLE}”` })).toBeVisible();
  await noHorizontalScroll(page);
  await shot(page, "details");

  // Timeline (KAN-180): opens inside the details and wraps at every width.
  const timeline = page.locator("[data-details] details").filter({ has: page.locator("summary", { hasText: /Timeline \(\d+\)/ }) });
  await timeline.locator("summary").first().click();
  await expect(timeline).toHaveAttribute("open", "");
  await noHorizontalScroll(page);

  // Run Automation: opens from the keyboard, stays on screen, Escape closes it and focus stays on its button.
  const menuButton = page.getByRole("button", { name: /Run Automation/ });
  await menuButton.focus();
  await page.keyboard.press("Enter");
  await expect(menuButton).toHaveAttribute("aria-expanded", "true");
  const menu = page.getByRole("menu", { name: "Run Automation" });
  await expect(menu).toBeVisible();
  await withinScreen(page, menu, "the Run Automation menu");
  await noHorizontalScroll(page);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(menuButton).toHaveAttribute("aria-expanded", "false");
  await expect(menuButton).toBeFocused();
});

test("approve: a written draft is approved for publication from its details", async ({ page }, info) => {
  const title = approveTitle(info.project.name);
  await page.goto(`/admin/calendar?q=${encodeURIComponent(title)}#list`);
  await detailsLink(page, title).click();
  const details = page.locator("[data-details]");
  await expect(details).toBeVisible();

  // Drafts and images → Publication (the panel loads when it is opened).
  await details.locator("summary", { hasText: "Drafts and images" }).click();
  await details.locator("summary", { hasText: /^Publication$/ }).click();
  const approve = details.getByRole("button", { name: "Approve for publication" });
  await expect(approve).toBeVisible({ timeout: 30_000 });
  await withinScreen(page, approve, "the Approve button");
  await noHorizontalScroll(page);
  await approve.click();

  await expect(details.getByRole("status").filter({ hasText: "Done." })).toBeVisible({ timeout: 30_000 });
  await expect(details.getByText(/Approved by e2e-admin@example\.com/)).toBeVisible();
  await expect(approve).toHaveCount(0);
  await noHorizontalScroll(page);
  await shot(page, "approved");
});

/** The Calendar's expandable panels (Phase 03, D-342), in page order. */
const PANELS = ["planner", "review", "discovery", "results", "promotion", "control"] as const;

test("panels: every Calendar panel opens on the one page and fits the screen", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/admin/calendar?panels=${PANELS.join(",")}#panel-planner`);
  await expect(page.getByRole("heading", { level: 1, name: "Editorial Calendar" })).toBeVisible();
  for (const id of PANELS) {
    const panel = page.locator(`section[data-panel="${id}"]`);
    await expect(panel, `the ${id} panel is on the page`).toHaveCount(1);
    await expect(panel, `the ${id} panel is open`).toHaveAttribute("data-open", "true");
    await expect(panel.locator(`#panel-${id}-body`)).toBeVisible();
    await withinScreen(page, panel, `the ${id} panel`);
  }
  // Panels, not tabs or a second menu (Phase 03).
  expect(await page.locator('main [role="tab"], main [role="tablist"]').count(), "no tabs on the Calendar page").toBe(0);
  await noHorizontalScroll(page);
  await shot(page, "panels");

  // A panel's heading closes it through the address; the others stay open.
  await page.locator("#panel-review-h").getByRole("link").click();
  await expect(page.locator('section[data-panel="review"]')).toHaveAttribute("data-open", "false");
  await expect(page.locator('section[data-panel="results"]')).toHaveAttribute("data-open", "true");
  await noHorizontalScroll(page);
});

test("old addresses: the Calendar's former sub-pages open their panel", async ({ page }) => {
  for (const [path, id] of [
    ["/admin/calendar/planner", "planner"],
    ["/admin/calendar/discovery", "discovery"],
    ["/admin/calendar/results", "results"],
  ] as const) {
    await page.goto(path);
    await expect(page, `${path} lands on the Calendar`).toHaveURL(/\/admin\/calendar(\?|#|$)/);
    await expect(page.locator(`section[data-panel="${id}"]`), `${path} opens the ${id} panel`).toHaveAttribute("data-open", "true");
  }
});

test("settings: Editorial settings is one searchable page that fits the screen", async ({ page }) => {
  await page.goto("/admin/calendar/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Editorial Settings" })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search editorial settings" });
  await expect(search).toBeVisible();
  await withinScreen(page, search, "the settings search");
  expect(await page.locator('main [role="tab"], main [role="tablist"]').count(), "no tabs on Editorial settings").toBe(0);
  await noHorizontalScroll(page);
  await shot(page, "settings");

  // Every section heading is a button that opens it in place; opening one keeps the page within the screen.
  const sections = page.locator('section[id^="editorial-settings-"]');
  const first = sections.first().locator(":scope > button[aria-expanded]");
  await expect(first).toBeVisible();
  if ((await first.getAttribute("aria-expanded")) !== "true") await first.click();
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await noHorizontalScroll(page);

  // Searching narrows the page to the matching sections, still within the screen.
  await search.fill("approval");
  await expect(sections.locator("visible=true").first()).toBeVisible();
  await noHorizontalScroll(page);
  await shot(page, "settings-search");

  // The former sub-pages (Discovery, Writing, Publishing) land on this one page.
  for (const old of ["discovery", "writing", "publishing"]) {
    await page.goto(`/admin/calendar/settings/${old}`);
    await expect(page, `/admin/calendar/settings/${old} lands on Editorial settings`).toHaveURL(/\/admin\/calendar\/settings(\?|#|$)/);
  }
});
