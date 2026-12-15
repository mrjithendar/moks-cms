import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * D-320, the Overview group's sub-items: Dashboard → Search & traffic (/admin/traffic, admins) and User manual (its
 * guides) → FAQs (/admin/user-manual/faq) and Settings reference (/admin/user-manual/settings-reference, admins). The
 * old addresses (`/admin?range=…`, `/admin/user-manual?kind=faq|settings`, `/admin/seo`) open the new pages with their
 * query.
 */
vi.mock("server-only", () => ({}));
const redirects: string[] = [];
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  useRouter: () => ({ push: () => {} }),
  usePathname: () => "/admin/user-manual",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
let role: "admin" | "author" = "admin";
vi.mock("@/lib/session", () => ({ requireRole: async (...roles: string[]) => (roles.includes(role) ? { id: "u1", name: "Ada Admin", email: "a@example.com", role } : Promise.reject(new Error("denied"))) }));
vi.mock("@/lib/dashboard", () => ({ dashboardData: async () => Promise.reject(new Error("the dashboard's data is not needed here")) }));
vi.mock("@/lib/site-config", () => ({ getSiteConfig: async () => ({ config: { general: { features: { publicGuide: false } } } }) }));

const { arrangeMenu, currentOf, HELP_HREF, MENU_HOMES, MENU_PLACES } = await import("@/lib/admin-menu");
const { moduleOfPath } = await import("@/lib/modules");
const { dashboardTrafficAddress, manualKindAddress, MANUAL_FAQ_PATH, MANUAL_SETTINGS_PATH, TRAFFIC_PATH } = await import("@/lib/overview-addresses");
const { seoRedirectTarget } = await import("@/lib/seo-intel/old-urls");
const { GUIDE, GUIDE_ADMIN_BASE, GUIDE_RESERVED_IDS, guideArticlePath, guideFor } = await import("@/lib/user-guide");
const { settingsReference } = await import("@/lib/user-guide-settings");
const { GuideBrowser } = await import("@/components/guide/GuideBrowser");

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const layout = read("src/app/admin/layout.tsx");
/** The layout's pages as an admin gets them, and as an author (every `...(isAdmin ? [...] : [])` left out). */
const hrefsOf = (src: string) => [...src.matchAll(/href: "(\/admin[^"]*)", label: "([^"]+)"/g)].map((m) => ({ href: m[1]!, label: m[2]!, section: "" }));
const ADMIN = hrefsOf(layout);
const AUTHOR = hrefsOf(layout.replace(/\.\.\.\(isAdmin\s*\?[\s\S]*?: \[\]\)/g, ""));

beforeEach(() => {
  redirects.length = 0;
  role = "admin";
});

describe("the Overview menu (D-320)", () => {
  it("has Search & traffic under Dashboard, and FAQs and Settings reference under User manual", () => {
    expect(MENU_PLACES.filter(([, p]) => p.group === "overview").map(([href, p]) => [href, p.title, p.parent])).toEqual([
      ["/admin", "Dashboard", undefined],
      [TRAFFIC_PATH, "Search & traffic", "/admin"],
      [HELP_HREF, "User manual", undefined],
      [MANUAL_FAQ_PATH, "FAQs", HELP_HREF],
      [MANUAL_SETTINGS_PATH, "Settings reference", HELP_HREF],
    ]);
    expect(TRAFFIC_PATH).toBe("/admin/traffic");
    expect(MANUAL_FAQ_PATH).toBe("/admin/user-manual/faq");
    expect(MANUAL_SETTINGS_PATH).toBe("/admin/user-manual/settings-reference");
  });

  it("draws them indented for an admin; an author gets FAQs only, as before (no traffic, no settings reference)", () => {
    const overview = (items: typeof ADMIN) => arrangeMenu(items).groups.find((g) => g.id === "overview")!.items.map((i) => [i.href, i.parent]);
    expect(overview(ADMIN)).toEqual([
      ["/admin", undefined],
      [TRAFFIC_PATH, "/admin"],
      [HELP_HREF, undefined],
      [MANUAL_FAQ_PATH, HELP_HREF],
      [MANUAL_SETTINGS_PATH, HELP_HREF],
    ]);
    expect(overview(AUTHOR)).toEqual([
      ["/admin", undefined],
      [HELP_HREF, undefined],
      [MANUAL_FAQ_PATH, HELP_HREF],
    ]);
  });

  it("marks each sub-page as the current page; guides, questions and the printable manual mark User manual", () => {
    expect(currentOf(ADMIN, "/admin")?.href).toBe("/admin");
    expect(currentOf(ADMIN, TRAFFIC_PATH)?.href).toBe(TRAFFIC_PATH);
    expect(currentOf(ADMIN, HELP_HREF)?.href).toBe(HELP_HREF);
    expect(currentOf(ADMIN, MANUAL_FAQ_PATH)?.href).toBe(MANUAL_FAQ_PATH);
    expect(currentOf(ADMIN, MANUAL_SETTINGS_PATH)?.href).toBe(MANUAL_SETTINGS_PATH);
    for (const p of [`${GUIDE_ADMIN_BASE}/tour`, `${GUIDE_ADMIN_BASE}/print`]) expect(currentOf(ADMIN, p)?.href, p).toBe(HELP_HREF);
    // No home sends them elsewhere, and no module owns them.
    expect(MENU_HOMES.some(([p]) => p.startsWith(TRAFFIC_PATH) || p.startsWith(HELP_HREF))).toBe(false);
    for (const p of [TRAFFIC_PATH, MANUAL_FAQ_PATH, MANUAL_SETTINGS_PATH]) expect(moduleOfPath(p), p).toBeNull();
  });
});

describe("Search & traffic is a page of its own (D-320)", () => {
  it("is the block that closed the Dashboard, with its view controls, for admins", () => {
    const page = read("src/app/admin/traffic/page.tsx");
    for (const part of ["<SeoOverview", "<SeoViewControls", "shellData()", 'requireRole("admin")']) expect(page, part).toContain(part);
    const dashboard = read("src/app/admin/page.tsx");
    for (const part of ["SeoOverview", "SeoViewControls", "shellData"]) expect(dashboard, part).not.toContain(part);
  });

  it("builds the old Dashboard address's new home, query kept", () => {
    expect(dashboardTrafficAddress({ range: "90", compare: "1" })).toBe("/admin/traffic?range=90&compare=1");
    expect(dashboardTrafficAddress({ range: "custom", start: "2026-11-01", end: "2026-11-30", device: "mobile" })).toBe("/admin/traffic?range=custom&start=2026-11-01&end=2026-11-30&device=mobile");
    expect(dashboardTrafficAddress({})).toBeNull();
    expect(dashboardTrafficAddress({ other: "x" })).toBeNull();
    // The old SEO overview (/admin/seo, D-86) opens it too, with its query (added by its redirect page).
    expect(seoRedirectTarget([])).toBe(TRAFFIC_PATH);
  });

  it("the Dashboard sends an admin's /admin?range=… there; an author's Dashboard does not move", async () => {
    const Dashboard = (await import("@/app/admin/page")).default;
    await expect(Dashboard({ searchParams: Promise.resolve({ range: "7", compare: "1" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/traffic?range=7&compare=1");
    role = "author";
    // Not redirected: it goes on to load the Dashboard's data (mocked to fail here).
    await expect(Dashboard({ searchParams: Promise.resolve({ range: "7" }) })).rejects.toThrow("the dashboard's data is not needed here");
    expect(redirects).toHaveLength(1);
  });
});

describe("FAQs and Settings reference are pages under User manual (D-320)", () => {
  it("keeps every guide and question off the sub-pages' addresses", () => {
    expect(GUIDE_RESERVED_IDS).toEqual(expect.arrayContaining(["print", "faq", "settings-reference"]));
    const subPages = new Set([MANUAL_FAQ_PATH, MANUAL_SETTINGS_PATH, `${GUIDE_ADMIN_BASE}/print`]);
    for (const e of GUIDE) expect(subPages.has(guideArticlePath(GUIDE_ADMIN_BASE, e.id)), e.id).toBe(false);
  });

  it("builds the old ?kind= views' new homes, search and category kept", () => {
    expect(manualKindAddress({ kind: "faq", q: "backup", area: "Operations" })).toBe("/admin/user-manual/faq?q=backup&area=Operations");
    expect(manualKindAddress({ kind: "settings", q: "smtp" })).toBe("/admin/user-manual/settings-reference?q=smtp");
    expect(manualKindAddress({ kind: "settings" })).toBe("/admin/user-manual/settings-reference");
    for (const kind of ["guide", "all", undefined, "nonsense"]) expect(manualKindAddress({ kind, q: "x" }), String(kind)).toBeNull();
  });

  it("the manual's home redirects the old views; the Settings view stays for an author, who has no reference", async () => {
    const Home = (await import("@/app/admin/user-manual/page")).default;
    await expect(Home({ searchParams: Promise.resolve({ kind: "faq", q: "publish" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/user-manual/faq?q=publish");
    await expect(Home({ searchParams: Promise.resolve({ kind: "settings", area: "Operations" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/user-manual/settings-reference?area=Operations");
    role = "author";
    await expect(Home({ searchParams: Promise.resolve({ kind: "faq" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/user-manual/faq");
    const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({ kind: "settings" }) }));
    expect(redirects).toHaveLength(3);
    expect(html).toContain("Guides");
    expect(html).not.toContain(`href="${MANUAL_SETTINGS_PATH}"`);
  });

  it("each page shows and searches its own kind only, with no Guides / FAQ / Settings chips", () => {
    const entries = guideFor(true);
    const settings = settingsReference();
    const show = (only: "guide" | "faq" | "settings", q = "") => renderToStaticMarkup(<GuideBrowser entries={only === "settings" ? [] : entries} settings={only === "settings" ? settings : []} initial={{ q }} base={GUIDE_ADMIN_BASE} linkToAdmin only={only} />);
    const guides = show("guide");
    expect(guides).toContain('id="guide-guides"');
    expect(guides).not.toContain('id="guide-faq"');
    expect(guides).not.toContain('id="guide-settings"');
    for (const page of [guides, show("faq"), show("settings")]) for (const label of ["All", "Guides", "FAQ", "Settings"]) expect(page).not.toContain(`>${label}</button>`);
    const faq = show("faq");
    expect(faq).toContain('id="guide-faq"');
    expect(faq).not.toContain('id="guide-guides"');
    expect(faq).toMatch(/\d+ questions?</);
    const ref = show("settings");
    expect(ref).toContain('id="guide-settings"');
    expect(ref).not.toContain('id="guide-faq"');
    // A sub-page's sections are shown open.
    expect([...ref.matchAll(/<details[^>]*>/g)].every((m) => m[0].includes("open"))).toBe(true);
    // Search covers that kind alone: a word that names both a guide and a question finds only the page's own kind.
    const both = show("faq", "backup");
    expect(both).not.toContain('id="guide-guides"');
    expect(both).toContain('id="guide-faq"');
  });

  it("the public manual still has every kind on one page, with the chips", () => {
    const html = renderToStaticMarkup(<GuideBrowser entries={guideFor(false)} settings={settingsReference()} initial={{}} base="/user-manual" linkToAdmin={false} />);
    for (const id of ["guide-guides", "guide-faq", "guide-settings"]) expect(html).toContain(`id="${id}"`);
    for (const label of ["All", "Guides", "FAQ", "Settings"]) expect(html).toContain(`>${label}</button>`);
  });

  it("the Settings reference is for admins; FAQs for every staff role", () => {
    expect(read("src/app/admin/user-manual/settings-reference/page.tsx")).toContain('requireRole("admin")');
    expect(read("src/app/admin/user-manual/faq/page.tsx")).toContain('requireRole("admin", "author")');
  });
});
