import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests } from "@/db";
import type { NavItem } from "@/lib/admin-menu";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * SEO intelligence sub-items (D-318): every entry of the group with more than one page has its pages as sub-entries,
 * drawn under it; Content gaps, Site audit's and Reports' pages are no longer views in a select; Internal links and
 * Redirects are split into short pages; old addresses redirect.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let pathname = "/admin/keywords";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${url};307;` });
  },
  notFound: () => {},
}));
const ADMIN = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() } as SessionUser;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => ADMIN, requireRole: async () => ADMIN, requireUser: async () => ADMIN }));

const { arrangeMenu, currentOf, MENU_HOMES, MENU_PLACES } = await import("@/lib/admin-menu");
const { moduleOfPath } = await import("@/lib/modules");
const { VIEW_GROUPS } = await import("@/lib/page-views");
const { AdminSidebar } = await import("@/components/admin/AdminNav");

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const layout = read("src/app/admin/layout.tsx");
const ITEMS: NavItem[] = [...layout.matchAll(/href: "(\/admin[^"]*)", label: "([^"]+)"/g)].map((m) => ({ href: m[1]!, label: m[2]!, section: "" }));

/** The group as the menu draws it: [title, parent title or ""]. */
const SEO_MENU: [string, string][] = [
  ["Keywords", ""],
  ["Rank tracking", "Keywords"],
  ["Content opportunities", ""],
  ["Content gaps", "Content opportunities"],
  ["Backlinks", ""],
  ["Site audit", ""],
  ["Content audit", "Site audit"],
  ["Page insights", "Site audit"],
  ["Internal links", ""],
  ["Broken links", "Internal links"],
  ["Keyword links", "Internal links"],
  ["Link suggestions", "Internal links"],
  ["AI visibility", ""],
  ["Reports", ""],
  ["Search performance", "Reports"],
  ["Visitor analytics", "Reports"],
  ["Content analytics", "Reports"],
  ["Redirects", ""],
  ["Site folder rules", "Redirects"],
];
const SUB_PAGES = [
  "/admin/keywords/tracked",
  "/admin/recommendations/gaps",
  "/admin/content-audit",
  "/admin/page-insights",
  "/admin/links/broken",
  "/admin/links/keywords",
  "/admin/links/suggestions",
  "/admin/search",
  "/admin/analytics",
  "/admin/content/analytics",
  "/admin/redirects/site-folder",
];

describe("the SEO intelligence menu (D-318)", () => {
  it("lists each entry with its sub-entries under it, in order, for an admin", () => {
    const seo = arrangeMenu(ITEMS).groups.find((g) => g.id === "seo")!;
    const title = new Map(seo.items.map((i) => [i.href, i.title]));
    expect(seo.items.map((i) => [i.title, i.parent ? title.get(i.parent) : ""])).toEqual(SEO_MENU);
    // Every sub-page is listed by the layout for admins only, and is a page of the app.
    const open = layout.replace(/\.\.\.\(isAdmin\s*\?[\s\S]*?: \[\]\)/g, "");
    for (const href of SUB_PAGES) {
      expect(layout, href).toContain(`href: "${href}"`);
      expect(open, href).not.toContain(`href: "${href}"`);
      expect(existsSync(path.join(ROOT, "src/app/admin/(growth)", href.replace(/^\/admin\//, ""), "page.tsx")), href).toBe(true);
    }
  });

  it("draws the sub-entries indented in the sidebar", () => {
    pathname = "/admin/links/broken";
    const html = renderToStaticMarkup(<AdminSidebar items={ITEMS} role="admin" prefs={{ rail: false, pins: [] }} />);
    const links = [...html.matchAll(/<a ([^>]*)>/g)].map((m) => m[1]!);
    const subs = links.filter((a) => a.includes('data-nav-sub=""')).map((a) => /href="([^"]+)"/.exec(a)![1]!);
    expect(subs.filter((h) => SUB_PAGES.includes(h))).toEqual(SUB_PAGES);
    for (const parent of ["/admin/keywords", "/admin/recommendations", "/admin/technical", "/admin/links", "/admin/reports", "/admin/redirects"]) expect(subs, parent).not.toContain(parent);
    expect(links.find((a) => a.includes('href="/admin/links/broken"'))).toContain('aria-current="page"');
  });

  it("marks each sub-page as current, and the pages under it too", () => {
    for (const href of SUB_PAGES) expect(currentOf(ITEMS, href)?.href, href).toBe(href);
    expect(currentOf(ITEMS, "/admin/keywords", new URLSearchParams("view=striking"))?.href).toBe("/admin/keywords");
    expect(currentOf(ITEMS, "/admin/links", new URLSearchParams("sort=words"))?.href).toBe("/admin/links");
    expect(currentOf(ITEMS, "/admin/reports/1")?.href).toBe("/admin/reports");
    // CrewAI reports still redirects to Reports and marks it.
    expect(currentOf(ITEMS, "/admin/crewai/reports")?.href).toBe("/admin/reports");
    expect(MENU_HOMES.map(([p]) => p)).toEqual(expect.not.arrayContaining(SUB_PAGES));
    expect(MENU_HOMES).toContainEqual(["/admin/crewai/reports", "/admin/reports"]);
  });

  it("keeps the sub-pages the SEO agent's, behind its set-up notice", () => {
    for (const href of [...SUB_PAGES, "/admin/keywords", "/admin/links"]) expect(moduleOfPath(href), href).toBe("seo-agent");
    expect(MENU_PLACES.filter(([href]) => SUB_PAGES.includes(href)).every(([, p]) => p.group === "seo")).toBe(true);
    // Each new folder sits under its entry's module gate (Redirects has none, as before: the page works without the agent).
    for (const dir of ["recommendations", "links"]) expect(read(`src/app/admin/(growth)/${dir}/layout.tsx`), dir).toContain("SeoModuleLayout");
    expect(existsSync(path.join(ROOT, "src/app/admin/(growth)/redirects/layout.tsx"))).toBe(false);
  });

  it("has no select for Content opportunities, Site audit or Reports", () => {
    expect(VIEW_GROUPS).not.toContain("opportunities");
    expect(VIEW_GROUPS).not.toContain("site-audit");
    expect(VIEW_GROUPS).not.toContain("reports");
    for (const page of ["recommendations", "recommendations/gaps", "technical", "content-audit", "page-insights", "reports", "search", "analytics", "content/analytics"]) {
      expect(read(`src/app/admin/(growth)/${page}/page.tsx`), page).not.toContain("PageViewPicker");
    }
  });

  it("points the app's links at the sub-pages", () => {
    expect(read("src/components/seo/AskBlogSettingsCard.tsx")).toContain('href="/admin/recommendations/gaps"');
    expect(read("src/components/editorial/workspace/PromotionSection.tsx")).toContain('href="/admin/links/suggestions"');
    for (const f of ["src/components/seo/AskBlogSettingsCard.tsx", "src/lib/seo-workspace.ts", "src/lib/page-views.ts"]) expect(read(f), f).not.toMatch(/"\/admin\/keywords\?view=gaps"/);
  });
});

describe("old addresses (D-318)", () => {
  it("/admin/keywords?view=gaps opens Content gaps with its other keys; a keyword view opened on Content gaps goes to Keywords", async () => {
    const Keywords = (await import("@/app/admin/(growth)/keywords/page")).default;
    await expect(Keywords({ searchParams: Promise.resolve({ view: "gaps", days: "90", q: "helm" }) })).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/admin/recommendations/gaps?days=90&q=helm;307;" });
    await expect(Keywords({ searchParams: Promise.resolve({ view: "gaps" }) })).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/admin/recommendations/gaps;307;" });
    const Gaps = (await import("@/app/admin/(growth)/recommendations/gaps/page")).default;
    await expect(Gaps({ searchParams: Promise.resolve({ view: "striking", days: "7" }) })).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/admin/keywords?view=striking&days=7;307;" });
  });
});

describe("the split pages show their own parts (D-318)", () => {
  beforeEach(async () => {
    await freshDb();
  });
  afterEach(() => setDbForTests(undefined));

  type Page = (p: { searchParams: Promise<Record<string, string | undefined>> }) => Promise<React.ReactElement>;
  const render = async (mod: string, sp: Record<string, string> = {}) => {
    const P = (await import(/* @vite-ignore */ `@/app/admin/(growth)/${mod}/page`)).default as unknown as Page;
    return renderToStaticMarkup(await P({ searchParams: Promise.resolve(sp) }));
  };

  it("Internal links: counts, link graph and candidates; Broken links, Keyword links and Link suggestions each on their page", async () => {
    const main = await render("links", { sort: "words" });
    expect(main).toContain("Published articles");
    expect(main).toContain("Link graph");
    expect(main).toContain('href="?sort=outbound"');
    for (const part of ["Broken links (", "Keyword links (", "Pending link suggestions", ">Orphans (0)<", "Over-linked (", "Check links now"]) expect(main, part).not.toContain(part);

    const broken = await render("links/broken");
    expect(broken).toMatch(/<h1[^>]*>Broken links<\/h1>/);
    expect(broken).toContain("Broken links (0)");
    expect(broken).toContain("Check links now");
    expect(broken).not.toContain("Link graph");

    const keywords = await render("links/keywords");
    expect(keywords).toContain("Keyword links (0)");
    expect(keywords).toContain("within every limit shown on Internal links");

    const suggestions = await render("links/suggestions");
    expect(suggestions).toContain("Pending link suggestions");
    expect(suggestions).toContain(">Orphans (0)<");
    expect(suggestions).not.toContain("Keyword links (");
  });

  it("Redirects keeps its totals, form and database rows; Site folder rules lists the site folder's, with its own search", async () => {
    const main = await render("redirects");
    expect(main).toContain("Add a redirect");
    expect(main).toContain("Database (");
    expect(main).not.toContain("Site folder (");
    expect(main).toContain("listed read-only under Site folder rules");
    const files = await render("redirects/site-folder", { q: "zz-no-such-path" });
    expect(files).toMatch(/<h1[^>]*>Site folder rules<\/h1>/);
    expect(files).toContain("Site folder (0 matching, read-only)");
    expect(files).toContain('aria-label="Search the site folder&#x27;s rules"');
    expect(files).toContain('href="/admin/redirects/site-folder"'); // Clear
    expect(files).not.toContain("Add a redirect");
  });

  it("Content gaps keeps the keyword filters, saved views and export, and links a cluster to its queries on Keywords", async () => {
    const html = await render("recommendations/gaps", { days: "90" });
    expect(html).toMatch(/<h1[^>]*>Content gaps<\/h1>/);
    expect(html).toContain("0 content gaps");
    expect(html).toContain("asked on site");
    for (const f of ["Period", "Contains", "Saved views", "Export CSV"]) expect(html, f).toContain(f);
    expect(html).toContain('href="/api/admin/seo/keywords/export?days=90&amp;view=gaps"');
    expect(html).not.toContain('name="view"');
  });
});
