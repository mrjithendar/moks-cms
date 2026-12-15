import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Admin redesign, Phase 9: every admin address that existed before the redesign (master at 5e4efb3, 15 Dec 2026) keeps
 * opening something. The redesign moves pages (Calendar's Topics, Discovery, Pipeline, Results, Review queue and
 * Promotion become one page; settings move; menus change), and the owner approved the address changes on the
 * condition that each old address redirects, keeping its query string (Phase 1 plan, decisions of 15 Dec). So a clean
 * up may turn a page into a redirect, never delete it outright: this test fails when an address below has no page.
 * Remove an address from this list only with the owner's yes (AGENTS.md A6: redirects that drop URLs).
 *
 * People keep these in bookmarks, pinned menu entries (lib/admin-menu.ts NavPrefs.pins), links in mail sent by the
 * site (calendar notifications, reports) and the user guide.
 */
const LEGACY_ADMIN_ADDRESSES = [
  "/admin",
  "/admin/advanced",
  "/admin/ai-visibility",
  "/admin/ai-visibility/1",
  "/admin/analytics",
  "/admin/api-keys",
  "/admin/appearance",
  "/admin/article-index",
  "/admin/audit",
  "/admin/automation",
  "/admin/automation/mcp",
  "/admin/automation/skills",
  "/admin/automation/skills/registry/example",
  "/admin/backlinks",
  "/admin/backups",
  "/admin/backups/example",
  "/admin/backups/example/restore",
  "/admin/bookings",
  "/admin/cache",
  "/admin/calendar",
  "/admin/calendar/connect",
  "/admin/calendar/discovery",
  "/admin/calendar/pipeline",
  "/admin/calendar/pipeline/1",
  "/admin/calendar/results",
  "/admin/calendar/settings",
  "/admin/calendar/topics",
  "/admin/categories",
  "/admin/comments",
  "/admin/content-audit",
  "/admin/content/analytics",
  "/admin/content/profiles",
  "/admin/content/sources",
  "/admin/content/topics",
  "/admin/crewai",
  "/admin/crewai/agents",
  "/admin/crewai/agents/example",
  "/admin/crewai/categories",
  "/admin/crewai/config",
  "/admin/crewai/crews",
  "/admin/crewai/crews/example",
  "/admin/crewai/crews/custom/example",
  "/admin/crewai/crews/new",
  "/admin/crewai/flows",
  "/admin/crewai/flows/example",
  "/admin/crewai/flows/content/1",
  "/admin/crewai/flows/custom/example",
  "/admin/crewai/flows/new",
  "/admin/crewai/jobs",
  "/admin/crewai/jobs/1",
  "/admin/crewai/reports",
  "/admin/crewai/reports/1",
  "/admin/crewai/reports/new",
  "/admin/crewai/runs",
  "/admin/crewai/runs/1",
  "/admin/crewai/schedules",
  "/admin/crewai/workflows",
  "/admin/database",
  "/admin/email",
  "/admin/export",
  "/admin/integrations",
  "/admin/invoices",
  "/admin/invoices/1",
  "/admin/invoices/new",
  "/admin/invoices/settings",
  "/admin/keywords",
  "/admin/keywords/tracked",
  "/admin/lancedb",
  "/admin/links",
  "/admin/media",
  "/admin/media/alt-text",
  "/admin/media/generate",
  "/admin/messages",
  "/admin/models",
  "/admin/models/labels",
  "/admin/news",
  "/admin/news/drafts",
  "/admin/page-insights",
  "/admin/pages",
  "/admin/pages/example",
  "/admin/pages/new",
  "/admin/payments",
  "/admin/posts",
  "/admin/posts/1",
  "/admin/posts/1/insights",
  "/admin/posts/new",
  "/admin/posts/seo",
  "/admin/practice",
  "/admin/practice/catalog",
  "/admin/practice/problems",
  "/admin/practice/problems/1",
  "/admin/practice/problems/new",
  "/admin/privacy",
  "/admin/profile",
  "/admin/promotion",
  "/admin/recommendations",
  "/admin/redirects",
  "/admin/reports",
  "/admin/reports/1",
  "/admin/review",
  "/admin/review/1",
  "/admin/search",
  "/admin/seo",
  "/admin/seo/keywords",
  "/admin/settings",
  "/admin/settings/general",
  "/admin/storage",
  "/admin/sync",
  "/admin/system",
  "/admin/tags",
  "/admin/technical",
  "/admin/user-manual",
  "/admin/user-manual/example",
  "/admin/user-manual/print",
  "/admin/users",
] as const;

const APP = path.resolve(import.meta.dirname, "../src/app");

/** The address pattern of every admin page file: route groups, (growth), are not part of the address. */
function pagePatterns(dir = path.join(APP, "admin")): string[][] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return pagePatterns(full);
    if (!/^page\.(tsx|ts|jsx|js)$/.test(e.name)) return [];
    return [path.relative(APP, dir).split(path.sep).filter((s) => !/^\(.*\)$/.test(s))];
  });
}

/** Whether `segments` (an address) opens the page with `pattern`, as the App Router matches it. */
function opens(pattern: string[], segments: string[]): boolean {
  if (pattern.length === 0) return segments.length === 0;
  const [head, ...rest] = pattern;
  if (/^\[\[\.\.\..+\]\]$/.test(head!)) return true; // optional catch-all: zero or more
  if (/^\[\.\.\..+\]$/.test(head!)) return segments.length > 0; // catch-all: one or more
  if (segments.length === 0) return false;
  if (/^\[.+\]$/.test(head!) || head === segments[0]) return opens(rest, segments.slice(1));
  return false;
}

const patterns = pagePatterns();
const pageOf = (address: string) => patterns.find((p) => opens(p, address.split("?")[0]!.split("/").filter(Boolean)));

describe("admin addresses from before the redesign", () => {
  it("finds the admin pages", () => expect(patterns.length).toBeGreaterThan(50));

  it.each(LEGACY_ADMIN_ADDRESSES.map((a) => [a]))("%s still opens a page (the page itself, or a redirect to its new home)", (address) => {
    expect(pageOf(address), `${address} has no page: keep a page there that calls redirect() to its new home, query string kept`).toBeDefined();
  });

  it("matches addresses as the App Router does", () => {
    expect(opens(["admin", "news", "[[...path]]"], ["admin", "news"])).toBe(true);
    expect(opens(["admin", "news", "[[...path]]"], ["admin", "news", "a", "b"])).toBe(true);
    expect(opens(["admin", "posts", "[id]"], ["admin", "posts"])).toBe(false);
    expect(opens(["admin", "posts", "[id]"], ["admin", "posts", "1", "x"])).toBe(false);
    expect(opens(["admin", "x", "[...p]"], ["admin", "x"])).toBe(false);
    expect(pageOf("/admin/nothing-here")).toBeUndefined();
  });
});
