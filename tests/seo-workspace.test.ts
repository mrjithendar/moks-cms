import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { KEYWORD_VIEWS, keywordViewHref, SEO_WORKSPACE_PARTS, seoWorkspaceItems } from "@/lib/seo-workspace";

vi.mock("server-only", () => ({}));

/** Editorial calendar → SEO (D-168): lib/seo-workspace.ts is its one list; it must follow the keyword views the page knows. */
describe("the SEO workspace list", () => {
  it("has every keyword view the Keywords page knows, in its order, then the content tools", async () => {
    const { VIEWS } = await import("@/lib/seo-intel/keywords");
    expect(KEYWORD_VIEWS.map((v) => v.id)).toEqual([...VIEWS]);
    for (const v of KEYWORD_VIEWS) expect(v.description.length, v.id).toBeGreaterThan(20);
    const items = seoWorkspaceItems();
    expect(items.map((i) => i.label)).toEqual(["All queries", "Striking distance", "Low CTR", "Rising", "New", "Lost / declining", "Cannibalization", "Content gaps", "Tracked keywords", "Recommendations", "Content audit", "Internal linking", "Content analytics"]);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    const parts = new Set(SEO_WORKSPACE_PARTS.map((p) => p.id));
    for (const i of items) expect(parts.has(i.part), i.id).toBe(true);
    // Every entry is a page that exists.
    for (const i of items) {
      const route = i.href.split("?")[0]!.replace("/admin/", "");
      expect(existsSync(path.resolve(import.meta.dirname, "../src/app/admin/(growth)", route, "page.tsx")), i.href).toBe(true);
    }
  });

  it("keeps the person's filters when switching views, and starts the page, sort and view over", () => {
    expect(keywordViewHref("all")).toBe("/admin/keywords");
    expect(keywordViewHref("gaps")).toBe("/admin/keywords?view=gaps");
    expect(keywordViewHref("rising", "view=gaps&days=90&q=helm&offset=50&sort=gap:asc&tracked=1")).toBe("/admin/keywords?days=90&q=helm&tracked=1&view=rising");
    expect(keywordViewHref("all", new URLSearchParams({ view: "new", device: "mobile" }))).toBe("/admin/keywords?device=mobile");
    expect(seoWorkspaceItems("days=7").find((i) => i.id === "view-low_ctr")!.href).toBe("/admin/keywords?days=7&view=low_ctr");
    expect(seoWorkspaceItems("days=7").find((i) => i.id === "recommendations")!.href).toBe("/admin/recommendations");
  });
});
