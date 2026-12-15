import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { keywordViewGroup, pageViews, VIEW_GROUP_LABELS, VIEW_GROUPS } from "@/lib/page-views";
import { KEYWORD_VIEWS, keywordViewHref } from "@/lib/seo-workspace";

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

  it("puts every keyword view in exactly one group: content gaps under Content opportunities, the rest under Keywords", () => {
    const keywords = pageViews("keywords").map((v) => v.id);
    const opportunities = pageViews("opportunities").map((v) => v.id);
    for (const v of KEYWORD_VIEWS) {
      const group = keywordViewGroup(v.id);
      expect(group === "keywords" ? keywords : opportunities, v.id).toContain(v.id);
      expect(group === "keywords" ? opportunities : keywords, v.id).not.toContain(v.id);
    }
    expect(keywordViewGroup("gaps")).toBe("opportunities");
    expect(keywords).toEqual(["all", "striking", "low_ctr", "rising", "new", "lost", "cannibalization"]);
  });

  it("lists each group's views in order, every one a page that exists, no page in two groups", () => {
    expect(VIEW_GROUPS.map((g) => VIEW_GROUP_LABELS[g])).toEqual(["Keywords", "Content opportunities", "Site audit", "Reports", "AI settings"]);
    expect(pageViews("opportunities").map((v) => v.label)).toEqual(["Recommendations", "Content gaps"]);
    expect(pageViews("site-audit").map((v) => v.label)).toEqual(["Technical health", "Content audit", "Page insights"]);
    expect(pageViews("reports").map((v) => v.label)).toEqual(["Reports", "Search performance", "Visitor analytics", "Content analytics"]);
    expect(pageViews("ai-settings").map((v) => v.label)).toEqual(["AI & SEO settings", "Categories", "Import & export", "ML models", "Article index"]);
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
    expect(keywordViewHref("gaps")).toBe("/admin/keywords?view=gaps");
    expect(keywordViewHref("rising", "view=gaps&days=90&q=helm&offset=50&sort=gap:asc&tracked=1")).toBe("/admin/keywords?days=90&q=helm&tracked=1&view=rising");
    expect(keywordViewHref("all", new URLSearchParams({ view: "new", device: "mobile" }))).toBe("/admin/keywords?device=mobile");
    expect(pageViews("keywords", "days=7").find((v) => v.id === "low_ctr")!.href).toBe("/admin/keywords?days=7&view=low_ctr");
    // Content gaps opens fresh: the keyword filters are for queries, not for gaps.
    expect(pageViews("opportunities", "days=7").find((v) => v.id === "gaps")!.href).toBe("/admin/keywords?view=gaps");
  });
});
