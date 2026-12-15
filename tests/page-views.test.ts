import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OWN_PAGE_KEYWORD_VIEWS, pageViews, VIEW_GROUP_LABELS, VIEW_GROUPS } from "@/lib/page-views";
import { CONTENT_GAPS_PATH, contentGapsAddress, KEYWORD_VIEWS, keywordViewHref } from "@/lib/seo-workspace";

vi.mock("server-only", () => ({}));

const APP = path.resolve(import.meta.dirname, "../src/app/admin");

/** Whether an admin address is a page of the app (route groups and dynamic segments aside). */
function pageExists(href: string): boolean {
  const route = href.split(/[?#]/)[0]!.replace(/^\/admin\/?/, "");
  return [path.join(APP, route, "page.tsx"), path.join(APP, "(growth)", route, "page.tsx"), path.join(APP, "settings/[category]/page.tsx")].some(
    (p, i) => existsSync(p) && (i < 2 || /^settings\/[a-z-]+$/.test(route)),
  );
}

/** SEO Intelligence and AI & Automation (D-312): lib/page-views.ts is the one list of each menu entry's views. */
describe("the view groups", () => {
  it("knows every keyword view of the Keywords page, in its order", async () => {
    const { VIEWS } = await import("@/lib/seo-intel/keywords");
    expect(KEYWORD_VIEWS.map((v) => v.id)).toEqual([...VIEWS]);
    for (const v of KEYWORD_VIEWS) expect(v.description.length, v.id).toBeGreaterThan(20);
  });

  it("puts every keyword view but content gaps under Keywords; content gaps is a page of its own (D-318)", () => {
    const keywords = pageViews("keywords").map((v) => v.id);
    for (const v of KEYWORD_VIEWS) expect(keywords.includes(v.id), v.id).toBe(!OWN_PAGE_KEYWORD_VIEWS.includes(v.id));
    expect(OWN_PAGE_KEYWORD_VIEWS).toEqual(["gaps"]);
    expect(keywords).toEqual(["all", "striking", "low_ctr", "rising", "new", "lost", "cannibalization"]);
    expect(pageExists(CONTENT_GAPS_PATH)).toBe(true);
  });

  it("lists each group's views in order, every one a page that exists, no page in two groups", () => {
    // Content opportunities, Site audit and Reports (D-318) and AI settings (D-317) have sub-entries in the menu instead.
    expect(VIEW_GROUPS.map((g) => VIEW_GROUP_LABELS[g])).toEqual(["Keywords"]);
    const seen = new Map<string, string>();
    for (const g of VIEW_GROUPS) {
      const views = pageViews(g);
      expect(views.length, g).toBeGreaterThan(1);
      expect(new Set(views.map((v) => v.id)).size, g).toBe(views.length);
      for (const v of views) {
        expect(pageExists(v.href), v.href).toBe(true);
        const key = v.href.split("#")[0]!;
        expect(seen.get(key), `${v.href} in ${g} and ${seen.get(key)}`).toBeUndefined();
        seen.set(key, g);
      }
    }
  });

  it("keeps the person's filters when switching keyword views, and starts the page, sort and view over", () => {
    expect(keywordViewHref("all")).toBe("/admin/keywords");
    expect(keywordViewHref("gaps")).toBe("/admin/recommendations/gaps");
    expect(keywordViewHref("gaps", "view=striking&days=7&sort=gap:asc")).toBe("/admin/recommendations/gaps?days=7");
    expect(keywordViewHref("rising", "view=gaps&days=90&q=helm&offset=50&sort=gap:asc&tracked=1")).toBe("/admin/keywords?days=90&q=helm&tracked=1&view=rising");
    expect(keywordViewHref("all", new URLSearchParams({ view: "new", device: "mobile" }))).toBe("/admin/keywords?device=mobile");
    expect(pageViews("keywords", "days=7").find((v) => v.id === "low_ctr")!.href).toBe("/admin/keywords?days=7&view=low_ctr");
    // The old address of content gaps keeps every other key.
    expect(contentGapsAddress({ view: "gaps", days: "90", q: "helm" })).toBe("/admin/recommendations/gaps?days=90&q=helm");
    expect(contentGapsAddress({ view: "gaps" })).toBe("/admin/recommendations/gaps");
  });
});
