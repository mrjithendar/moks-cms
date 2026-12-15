import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Admin redesign clean-up (Phases 8 and 9) after D-312: SEO intelligence and AI & automation pages that are views of
 * one menu entry (lib/page-views.ts) leave the menu, the entry lights up while one is open, the page keeps its module's
 * set-up notice, and the merged CrewAI reports page redirects to its new home with the query kept. (AI settings' views
 * and Workflows are sub-items of their own since D-317: tests/admin-submenus-ai.test.ts.)
 */
vi.mock("server-only", () => ({}));
const redirects: string[] = [];
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  permanentRedirect: (to: string) => {
    redirects.push(`308 ${to}`);
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};308;` });
  },
}));

const { MENU_PLACES, currentOf, arrangeMenu } = await import("@/lib/admin-menu");
const { moduleOfPath } = await import("@/lib/modules");
const { pageViews } = await import("@/lib/page-views");
const { settingsCategoryHref } = await import("@/lib/settings-areas");
const { crewaiReportsAddress, keepQuery, searchPerformanceAddress, SEARCH_PERFORMANCE_PATH, visitorAnalyticsAddress, VISITOR_ANALYTICS_PATH } = await import("@/lib/legacy-ai-addresses");

const AI_SETTINGS = settingsCategoryHref("ai-seo");
/** Each page that left the menu, with the entry that is its home now. */
/** (Site audit's and Reports' other pages are their sub-entries since D-318: tests/admin-submenus-seo.test.tsx.) */
const HOMES: [page: string, home: string][] = [
  ["/admin/crewai/reports", "/admin/reports"],
  ["/admin/crewai/reports/new", "/admin/reports"],
];
const LEFT = [...new Set(HOMES.map(([p]) => p).filter((p) => !/\/new$/.test(p)))];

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

  it("are no longer views in a picker: Keywords keeps only its own views", () => {
    // No view of Site audit, Reports or AI settings is left in a picker: they are sub-entries (D-317, D-318).
    const views = pageViews("keywords").map((v) => v.href);
    for (const p of ["/admin/content-audit", "/admin/page-insights", "/admin/search", "/admin/analytics", "/admin/content/analytics", "/admin/crewai/categories", "/admin/models", "/admin/article-index"]) expect(views, p).not.toContain(p);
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
    expect(keepQuery("/x", { a: ["1", "2"], b: undefined })).toBe("/x?a=1&a=2");
  });

  it("the old page redirects there", async () => {
    const reports = (await import("@/app/admin/crewai/reports/page")).default;
    await expect(reports({ searchParams: Promise.resolve({ status: "ready", q: "seo" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/reports?status=ready&q=seo");
  });

  it("Search performance folded into Search & traffic (D-334): its address redirects there for good, period kept, and it left the menu", async () => {
    expect(searchPerformanceAddress({ range: "custom", start: "2026-11-01", end: "2026-11-30", searchType: "news" })).toBe("/admin/traffic?range=custom&start=2026-11-01&end=2026-11-30&searchType=news");
    expect(searchPerformanceAddress()).toBe("/admin/traffic");
    const page = (await import("@/app/admin/search/page")).default;
    await expect(page({ searchParams: Promise.resolve({ range: "90" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("308 /admin/traffic?range=90");
    expect(layoutHrefs).not.toContain(SEARCH_PERFORMANCE_PATH);
    expect(MENU_PLACES.map(([h]) => h)).not.toContain(SEARCH_PERFORMANCE_PATH);
    expect(fs.existsSync(path.resolve(import.meta.dirname, "../src/app/admin/(growth)/search"))).toBe(false);
  });

  it("Visitor analytics folded into Search & traffic's Visitors section (D-341): its address redirects there for good, filters kept, and it left the menu", async () => {
    expect(visitorAnalyticsAddress({ range: "7", device: "mobile", country: "India" })).toBe("/admin/traffic?range=7&device=mobile&country=India#visitors");
    expect(visitorAnalyticsAddress()).toBe("/admin/traffic#visitors");
    const page = (await import("@/app/admin/(growth)/analytics/page")).default;
    await expect(page({ searchParams: Promise.resolve({ range: "90", page: "/blog/" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("308 /admin/traffic?range=90&page=%2Fblog%2F#visitors");
    expect(layoutHrefs).not.toContain(VISITOR_ANALYTICS_PATH);
    expect(MENU_PLACES.map(([h]) => h)).not.toContain(VISITOR_ANALYTICS_PATH);
    // What only Visitor analytics showed now lives in the Visitors section.
    const visitors = fs.readFileSync(path.resolve(import.meta.dirname, "../src/components/seo/merged/TrafficSections.tsx"), "utf8");
    for (const part of ["Organic search sessions per day", "Engagement / session", "Views", 'show={["page", "category", "device", "country"]}', "more landing pages"]) expect(visitors, part).toContain(part);
    expect(visitors).not.toContain('href="/admin/analytics"');
  });
});
