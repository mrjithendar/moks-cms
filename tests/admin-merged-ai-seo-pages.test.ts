import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin redesign clean-up (Phases 8 and 9) after D-312: SEO intelligence and AI & automation pages that are views of
 * one menu entry (lib/page-views.ts) leave the menu, the entry lights up while one is open, the page keeps its module's
 * set-up notice, and the two merged pages (CrewAI reports, Workflows) redirect to their new homes with the query kept.
 */
vi.mock("server-only", () => ({}));
const redirects: string[] = [];
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
}));

const { MENU_PLACES, currentOf, arrangeMenu } = await import("@/lib/admin-menu");
const { moduleOfPath } = await import("@/lib/modules");
const { pageViews } = await import("@/lib/page-views");
const { settingsCategoryHref } = await import("@/lib/settings-areas");
const { crewaiReportsAddress, workflowsAddress, keepQuery } = await import("@/lib/legacy-ai-addresses");

const AI_SETTINGS = settingsCategoryHref("ai-seo");
/** Each page that left the menu, with the entry that is its home now. */
const HOMES: [page: string, home: string][] = [
  ["/admin/content-audit", "/admin/technical"],
  ["/admin/page-insights", "/admin/technical"],
  ["/admin/search", "/admin/reports"],
  ["/admin/analytics", "/admin/reports"],
  ["/admin/content/analytics", "/admin/reports"],
  ["/admin/crewai/reports", "/admin/reports"],
  ["/admin/crewai/reports/new", "/admin/reports"],
  ["/admin/crewai/workflows", "/admin/crewai/flows"],
  ["/admin/crewai/categories", AI_SETTINGS],
  ["/admin/crewai/config", AI_SETTINGS],
  ["/admin/models", AI_SETTINGS],
  ["/admin/models/labels", AI_SETTINGS],
  ["/admin/article-index", AI_SETTINGS],
];
const LEFT = [...new Set(HOMES.map(([p]) => p).filter((p) => !/\/(new|labels)$/.test(p)))];

const layout = fs.readFileSync(path.resolve(import.meta.dirname, "../src/app/admin/layout.tsx"), "utf8");
const layoutHrefs = [...layout.matchAll(/href: "(\/admin[^"]*)"/g)].map((m) => m[1]!);
const ITEMS = layoutHrefs.map((href) => ({ href, label: href, section: "" }));

describe("pages that are views of one entry leave the menu (D-312)", () => {
  it("are neither drawn nor placed, and their homes are", () => {
    for (const p of LEFT) {
      expect(layoutHrefs, p).not.toContain(p);
      expect(MENU_PLACES.map(([h]) => h), p).not.toContain(p);
    }
    for (const home of new Set(HOMES.map(([, h]) => h))) expect(layoutHrefs.includes(home) || MENU_PLACES.some(([h]) => h === home), home).toBe(true);
    const titles = arrangeMenu(ITEMS).groups.flatMap((g) => g.items.map((i) => i.href));
    for (const p of LEFT) expect(titles, p).not.toContain(p);
  });

  it("are still one select away: every view stays in its entry's picker", () => {
    const views = (["site-audit", "reports", "ai-settings"] as const).flatMap((g) => pageViews(g).map((v) => v.href));
    for (const p of ["/admin/content-audit", "/admin/page-insights", "/admin/search", "/admin/analytics", "/admin/content/analytics", "/admin/crewai/categories", "/admin/crewai/config", "/admin/models", "/admin/article-index"]) expect(views, p).toContain(p);
  });

  it.each(HOMES)("%s marks %s as the current entry and keeps the SEO agent's set-up notice", (page, home) => {
    const homeItem = { href: home, label: "home", section: "" };
    const items = [...ITEMS.filter((i) => i.href !== home), homeItem];
    expect(currentOf(items, page)?.href).toBe(home);
    expect(moduleOfPath(page)).toBe("seo-agent");
  });

  it("a page with its own entry still wins over a home, and the console's other pages stay its own", () => {
    const items = [...ITEMS, { href: AI_SETTINGS, label: "AI settings", section: "" }];
    expect(currentOf(items, "/admin/crewai/flows")?.href).toBe("/admin/crewai/flows");
    expect(currentOf(items, "/admin/crewai/runs/1")?.href).toBe("/admin/crewai/runs");
    expect(currentOf(items, "/admin/crewai")?.href).toBe("/admin/crewai");
    expect(currentOf(items, "/admin/reports/1")?.href).toBe("/admin/reports");
  });
});

describe("merged pages redirect, query kept (lib/legacy-ai-addresses.ts)", () => {
  beforeEach(() => void (redirects.length = 0));

  it("builds the addresses", () => {
    expect(crewaiReportsAddress({ q: "cost", category: "llm-cost", status: "failed", type: "last_30_days", from: "2026-12-01", to: "2026-12-10", page: "2" })).toBe("/admin/reports?q=cost&category=llm-cost&status=failed&type=last_30_days&from=2026-12-01&to=2026-12-10&page=2");
    expect(crewaiReportsAddress()).toBe("/admin/reports");
    expect(workflowsAddress()).toBe("/admin/crewai/flows#editorial-workflows");
    expect(workflowsAddress({ flow: "draft_topic_flow" })).toBe("/admin/crewai/flows?flow=draft_topic_flow#editorial-workflows");
    expect(keepQuery("/x", { a: ["1", "2"], b: undefined })).toBe("/x?a=1&a=2");
  });

  it("the old pages redirect there", async () => {
    const reports = (await import("@/app/admin/crewai/reports/page")).default;
    const workflows = (await import("@/app/admin/crewai/workflows/page")).default;
    await expect(reports({ searchParams: Promise.resolve({ status: "ready", q: "seo" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/reports?status=ready&q=seo");
    await expect(workflows({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/crewai/flows#editorial-workflows");
  });
});
