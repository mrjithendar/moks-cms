// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavItem, NavPrefs } from "@/lib/admin-menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let pathname = "/admin/backlinks";
let search = "";
const push = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams(search), useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { AdminSidebar } = await import("@/components/admin/AdminNav");
const { arrangeMenu, currentOf, filterMenu, HELP_HREF, MENU_GROUPS, MENU_PLACES, NAV_PREFS_COOKIE, readNavPrefs, SETTINGS_IN_MENU, writeNavPrefs } = await import("@/lib/admin-menu");

// What the layout would list for an admin (a sample), plus a page the menu has never heard of.
const ITEMS: NavItem[] = [
  { href: "/admin", label: "Dashboard", section: "Overview" },
  { href: "/admin/user-manual", label: "User manual", section: "Overview" },
  // Phase 03 (D-342): the Editorial group as the owner listed it, with the review badge on the Calendar.
  { href: "/admin/calendar", label: "Editorial calendar", badge: 3, section: "Editorial" },
  // D-447: the Calendar's panels are its sub-entries again (one of them here).
  { href: "/admin/calendar?panels=review", label: "Calendar: Review queue", section: "Editorial" },
  { href: "/admin/posts", label: "Posts", section: "Editorial" },
  { href: "/admin/pages", label: "Pages", section: "Editorial" },
  { href: "/admin/media", label: "Media", section: "Editorial" },
  { href: "/admin/categories", label: "Categories", section: "Editorial" },
  { href: "/admin/tags", label: "Tags", section: "Editorial" },
  { href: "/admin/comments", label: "Comments", badge: 4, section: "Editorial" },
  { href: "/admin/content/sources", label: "Content sources", section: "Editorial" },
  { href: "/admin/calendar/settings", label: "Editorial settings", section: "Editorial" },
  { href: "/admin/messages", label: "Messages", badge: 2, section: "Administration" },
  { href: "/admin/bookings", label: "Bookings", section: "Administration" },
  { href: "/admin/keywords", label: "Keywords", section: "SEO" },
  { href: "/admin/keywords/tracked", label: "Rank tracking", section: "SEO" },
  { href: "/admin/backlinks", label: "Backlinks", section: "SEO" },
  { href: "/admin/reports", label: "SEO-AI reports", section: "SEO" },
  { href: "/admin/automation/skills", label: "Skills", section: "AI & automation" },
  { href: "/admin/appearance", label: "Appearance", section: "Administration" },
  { href: "/admin/practice", label: "Python practice", section: "Administration" },
  // Settings categories as lib/settings-areas.ts settingsMenuItems gives them, filtered to SETTINGS_IN_MENU.
  { href: "/admin/settings/general", label: "General settings", section: "Settings" },
  { href: "/admin/settings/integrations", label: "Integrations settings", section: "Settings" },
  { href: "/admin/somewhere-new", label: "Brand new page", section: "Operations" },
];

let container: HTMLDivElement;
let root: Root;
const header = (id: string) => container.querySelector<HTMLButtonElement>(`[data-group="${id}"] > button`)!;
const list = (id: string) => container.querySelector<HTMLUListElement>(`[data-group="${id}"] > ul`)!;
const currentLink = () => container.querySelector('a[aria-current="page"]');
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name || (name === "Menu" && b.getAttribute("aria-controls") === "admin-nav" && b.textContent?.trim().startsWith("Menu")))!;
const filterBox = () => container.querySelector<HTMLInputElement>('input[type="search"]')!;
const render = (prefs?: NavPrefs) => act(() => root.render(<AdminSidebar items={ITEMS} role="admin" prefs={prefs} />));
function type(value: string) {
  const el = filterBox();
  act(() => {
    // React tracks the value it last set; the element's own setter is how a real keystroke changes it.
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (set) set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
// The last cookie the menu wrote (captured, so the test does not depend on the test browser's cookie rules).
let written = "";
const cookie = () => readNavPrefs(new RegExp(`^${NAV_PREFS_COOKIE}=([^;]+)`).exec(written)?.[1]);

beforeEach(() => {
  pathname = "/admin/backlinks";
  search = "";
  push.mockClear();
  localStorage.clear();
  written = "";
  Object.defineProperty(document, "cookie", { configurable: true, get: () => written, set: (value: string) => void (written = value) });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** The views the layout lists from the view lists (D-322): their addresses are built, so the source has no literal. */
async function viewHrefs(): Promise<string[]> {
  const layout = readFileSync(path.resolve(__dirname, "../src/app/admin/layout.tsx"), "utf8");
  const v = await import("@/lib/admin-views");
  // Phase 03 (D-342): Editorial's views (Promotion's, Posts', Pages', Media's, Comments') are chosen on their pages;
  // the Calendar's panels and Editorial settings' sections are sub-entries again (D-447).
  const lists: Array<[string, string[]]> = [
    ["CALENDAR_MENU_PANELS", v.CALENDAR_MENU_PANELS.map(([panel]) => v.calendarPanelHref(panel))],
    ["EDITORIAL_SETTINGS_MENU_SECTIONS", v.EDITORIAL_SETTINGS_MENU_SECTIONS.map(([section]) => v.editorialSettingsSectionHref(section))],
    ["MESSAGE_VIEWS", v.MESSAGE_VIEWS.map(([status]) => `/admin/messages?status=${status}`)],
    ["BOOKING_VIEWS", v.BOOKING_VIEWS.map(([status]) => `/admin/bookings?status=${status}`)],
  ];
  for (const [name] of lists) expect(layout.includes(name), name).toBe(true);
  return lists.flatMap(([, hrefs]) => hrefs);
}

describe("how the menu is arranged (lib/admin-menu.ts)", () => {
  it("is five groups of direct links, in order, with their short names and badge totals (D-305)", () => {
    expect(MENU_GROUPS.map((g) => g.label)).toEqual(["Overview", "Editorial", "SEO intelligence", "AI & automation", "Administration"]);
    const { groups } = arrangeMenu(ITEMS);
    expect(groups.map((g) => g.id)).toEqual(["overview", "editorial", "seo", "ai", "admin", "more-operations"]);
    const by = Object.fromEntries(groups.map((g) => [g.id, g]));
    expect(by.overview!.items.map((i) => i.title)).toEqual(["Dashboard", "User manual"]);
    expect(by.editorial!.items.map((i) => i.title)).toEqual(["Calendar", "Review queue", "Posts", "Pages", "Media", "Categories", "Tags", "Comments", "Editorial settings", "Content sources"]);
    expect(by.seo!.items.map((i) => i.title)).toEqual(["Keywords", "Rank tracking", "Backlinks", "Reports"]);
    expect(by.ai!.items.map((i) => i.title)).toEqual(["Skills"]);
    expect(by.admin!.items.map((i) => i.title)).toEqual(["Messages", "Bookings", "Appearance", "Python practice", "Settings", "Integrations"]);
    expect([by.editorial!.badge, by.seo!.badge, by.admin!.badge]).toEqual([7, 0, 2]);
  });

  it("draws sub-entries only under an entry of their own group, right after it, at most two levels deep (D-315, D-316 to D-320, D-322)", () => {
    const children = MENU_PLACES.filter(([, place]) => place.parent);
    const parentOf = new Map(MENU_PLACES.map(([href, place]) => [href, place.parent]));
    const under = (href: string, top: string): boolean => {
      for (let p = parentOf.get(href); p; p = parentOf.get(p)) if (p === top) return true;
      return false;
    };
    for (const [href, place] of children) {
      const at = MENU_PLACES.findIndex(([h]) => h === place.parent);
      expect(at, href).toBeGreaterThanOrEqual(0);
      const [, parent] = MENU_PLACES[at]!;
      expect(parent.group, href).toBe(place.group);
      // Two levels at most: a parent's own parent is a top entry (D-322: Promotion's views, History's kinds).
      if (parent.parent) expect(parentOf.get(parent.parent), href).toBeUndefined();
      // Between the parent and this entry there are only the parent's other sub-entries and their own.
      const here = MENU_PLACES.findIndex(([h]) => h === href);
      expect(here, href).toBeGreaterThan(at);
      expect(MENU_PLACES.slice(at + 1, here).every(([h]) => under(h, place.parent!)), href).toBe(true);
    }
    // D-447 (the owner's "bring them back"): Editorial's sub-entries are under the Calendar (its panels, as links that
    // open the one Calendar page on that panel), Posts, Media and Editorial settings. The Calendar's old sub-pages are
    // not entries (their addresses redirect to the Calendar).
    const editorialSubs = MENU_PLACES.filter(([, p]) => p.group === "editorial" && p.parent);
    expect([...new Set(editorialSubs.map(([, p]) => p.parent))]).toEqual(["/admin/calendar", "/admin/posts", "/admin/media", "/admin/calendar/settings"]);
    expect(editorialSubs.filter(([, p]) => p.parent === "/admin/calendar").map(([href, p]) => [href, p.title])).toEqual([
      ["/admin/calendar?panels=planner", "Planner"],
      ["/admin/calendar?panels=discovery", "Discovery"],
      ["/admin/calendar?panels=review", "Review queue"],
      ["/admin/calendar?panels=results", "Results"],
      ["/admin/calendar?panels=promotion", "Promotion"],
    ]);
    expect(editorialSubs.length).toBe(15);
    for (const href of ["/admin/calendar/topics", "/admin/calendar/pipeline", "/admin/calendar/planner", "/admin/calendar/discovery", "/admin/review", "/admin/calendar/results", "/admin/promotion"]) expect(MENU_PLACES.some(([h]) => h === href), href).toBe(false);
    // Every entry is a page of its own: no anchor, no duplicate; an address with a query is a view of a page (D-322),
    // and only sub-entries have one.
    expect(MENU_PLACES.filter(([href]) => href.includes("#")).map(([href]) => href)).toEqual([]);
    for (const [href, place] of MENU_PLACES.filter(([h]) => h.includes("?"))) expect(place.parent, href).toBeDefined();
    expect(new Set(MENU_PLACES.map(([href]) => href)).size).toBe(MENU_PLACES.length);
    expect(MENU_PLACES.every(([, place]) => !("heading" in place))).toBe(true);
    // Pages not built yet are not in the menu.
    for (const word of ["Competitors", "License", "Lab"]) expect(MENU_PLACES.some(([, p]) => p.title === word), word).toBe(false);
  });

  it("puts Messages, Bookings, Payments, Invoices and Python practice in Administration (Phase 03 moved the first two)", () => {
    const group = new Map(MENU_PLACES);
    expect(["/admin/messages", "/admin/bookings"].map((h) => group.get(h)?.group)).toEqual(["admin", "admin"]);
    expect(["/admin/payments", "/admin/invoices", "/admin/practice"].map((h) => group.get(h)?.group)).toEqual(["admin", "admin", "admin"]);
    expect(group.get("/admin/redirects")?.group).toBe("seo");
    expect(group.get(HELP_HREF)?.group).toBe("overview");
    expect(SETTINGS_IN_MENU).toEqual(["general", "integrations", "email", "security", "ai-seo"]);
  });

  it("never loses a page it does not know: it gets a group named after its old category", () => {
    const more = arrangeMenu(ITEMS).groups.at(-1)!;
    expect(more).toMatchObject({ id: "more-operations", label: "Operations", icon: "more" });
    expect(more.items.map((i) => i.title)).toEqual(["Brand new page"]);
  });

  it("leaves out groups with nothing for this person, and calls Administration “Your account” for someone without the Users page", () => {
    const author = arrangeMenu([
      { href: "/admin", label: "Dashboard", section: "Overview" },
      { href: "/admin/posts", label: "Posts", section: "Editorial" },
      { href: "/admin/profile", label: "Author profile", section: "Administration" },
      { href: "/admin/api-keys", label: "API keys", section: "Administration" },
    ]);
    expect(author.groups.map((g) => g.label)).toEqual(["Overview", "Editorial", "Your account"]);
    expect(author.groups.at(-1)!.items.map((i) => i.title)).toEqual(["Profile", "API keys"]);
    expect(arrangeMenu([...ITEMS, { href: "/admin/users", label: "Users", section: "Administration" }]).groups.find((g) => g.id === "admin")?.label).toBe("Administration");
  });

  it("knows a place for every page the admin layout lists, in a group that exists", async () => {
    const layout = readFileSync(path.resolve(__dirname, "../src/app/admin/layout.tsx"), "utf8");
    const { settingsMenuItems, settingsCategoryHref } = await import("@/lib/settings-areas");
    const inMenu = new Set(SETTINGS_IN_MENU.map((id) => settingsCategoryHref(id)));
    const listed = [...[...layout.matchAll(/href: "(\/admin[^"]*)"/g)].map((m) => m[1]!), ...settingsMenuItems({ seoAgent: true }).map((i) => i.href).filter((h) => inMenu.has(h)), ...(await viewHrefs())];
    expect(listed.length).toBeGreaterThan(40);
    const placed = new Set(MENU_PLACES.map(([href]) => href));
    expect(listed.filter((href) => !placed.has(href)), "pages without a place in lib/admin-menu.ts (they would show under their old category)").toEqual([]);
    const ids = new Set(MENU_GROUPS.map((g) => g.id));
    expect(MENU_PLACES.filter(([, place]) => !ids.has(place.group)).map(([href]) => href)).toEqual([]);
    expect(new Set(MENU_PLACES.map(([href]) => href)).size).toBe(MENU_PLACES.length);
    // And the other way: a place the layout never lists is a page nobody finds in the sidebar.
    const shown = new Set(listed);
    expect(MENU_PLACES.map(([href]) => href).filter((href) => !shown.has(href)), "places in lib/admin-menu.ts that src/app/admin/layout.tsx never lists").toEqual([]);
  });

  it("keeps the permissions: authors see no admin-only page", () => {
    const layout = readFileSync(path.resolve(__dirname, "../src/app/admin/layout.tsx"), "utf8");
    // The hrefs outside every `isAdmin ?` block are the pages an author sees, as before D-305.
    const open = layout.replace(/\.\.\.\(isAdmin\s*\?[\s\S]*?: \[\]\)/g, "");
    const forAuthors = [...open.matchAll(/href: "(\/admin[^"]*)"/g)].map((m) => m[1]);
    expect(forAuthors).toEqual(["/admin", "/admin/user-manual", "/admin/user-manual/faq", "/admin/posts", "/admin/posts/seo", "/admin/pages", "/admin/media", "/admin/media/alt-text", "/admin/media/generate", "/admin/media/generate/history", "/admin/categories", "/admin/tags", "/admin/comments", "/admin/profile", "/admin/api-keys", "/admin/practice", "/admin/practice/problems", "/admin/practice/catalog"]);
  });

  it("the current page is the longest matching link; views of a page mark that page", () => {
    expect(currentOf(ITEMS, "/admin/settings/integrations", new URLSearchParams("section=mcp"))?.label).toBe("Integrations settings");
    // Settings categories that are not menu entries, and /admin/settings itself (it opens General), mark Settings.
    expect(currentOf(ITEMS, "/admin/settings")?.href).toBe("/admin/settings/general");
    expect(currentOf(ITEMS, "/admin/settings/storage")?.href).toBe("/admin/settings/general");
    expect(currentOf(ITEMS, "/admin/automation/skills")?.label).toBe("Skills");
    expect(currentOf(ITEMS, "/admin")?.label).toBe("Dashboard");
    expect(currentOf(ITEMS, "/admin/posts/new")?.label).toBe("Posts");
    expect(currentOf(ITEMS, "/admin/appearance", new URLSearchParams("section=theme"))?.label).toBe("Appearance");
    expect(currentOf(ITEMS, "/admin/keywords", new URLSearchParams("view=gaps"))?.label).toBe("Keywords");
    expect(currentOf(ITEMS, "/admin/keywords/tracked")?.label).toBe("Rank tracking");
    // Phase 03 (D-342): every old Calendar view and sub-page marks the one Calendar entry; one draft's review marks the
    // Review queue sub-entry (D-447), and Promotion falls back to the Calendar where its sub-entry is not listed.
    for (const p of ["/admin/calendar", "/admin/calendar/topics", "/admin/calendar/pipeline", "/admin/calendar/planner", "/admin/calendar/discovery", "/admin/calendar/results", "/admin/promotion"]) expect(currentOf(ITEMS, p)?.href, p).toBe("/admin/calendar");
    for (const p of ["/admin/review", "/admin/review/abc"]) expect(currentOf(ITEMS, p)?.href, p).toBe("/admin/calendar?panels=review");
    expect(currentOf(ITEMS, "/admin/calendar", new URLSearchParams("panels=review"))?.href).toBe("/admin/calendar?panels=review");
    expect(currentOf(ITEMS, "/admin/calendar", new URLSearchParams("panels=planner,review"))?.href).toBe("/admin/calendar");
    expect(currentOf(ITEMS, "/admin/calendar/settings", new URLSearchParams("group=media"))?.label).toBe("Editorial settings");
    expect(currentOf(ITEMS, "/admin/content/sources/abc")?.href).toBe("/admin/content/sources");
    expect(currentOf(ITEMS, "/admin/content/topics")?.href).toBe("/admin/calendar/settings");
    expect(currentOf(ITEMS, "/admin/content/profiles/new")?.href).toBe("/admin/calendar/settings");
    expect(currentOf(ITEMS, "/admin/nowhere")).toBeUndefined();
  });

  it("filters by every word typed, across names, short names and groups", () => {
    const menu = arrangeMenu(ITEMS);
    const found = (text: string) => filterMenu(menu, text).map((m) => m.entry.label);
    expect(found("back")).toEqual(["Backlinks"]);
    // Bookings is Administration's since Phase 03 (called "Your account" here: the sample has no Users page).
    expect(found("account bookings")).toEqual(["Bookings"]);
    expect(found("editorial bookings")).toEqual([]);
    expect(found("HELP")).toEqual(["User manual"]);
    expect(found("  ")).toEqual([]);
    expect(found("zzz")).toEqual([]);
    expect(filterMenu(menu, "back")[0]!.group).toBe("SEO intelligence");
    expect(found("settings editorial")).toEqual(["Editorial settings"]);
    expect(found("automation skills")).toEqual(["Skills"]);
  });

  it("reads the preferences cookie defensively", () => {
    expect(readNavPrefs(writeNavPrefs({ rail: true, pins: ["/admin/posts", "/admin/appearance?section=theme"] }))).toEqual({ rail: true, pins: ["/admin/posts", "/admin/appearance?section=theme"] });
    for (const bad of [undefined, null, "", "not json", "%7B", encodeURIComponent("[1,2]"), encodeURIComponent('"x"'), "x".repeat(3000)]) expect(readNavPrefs(bad), String(bad)).toEqual({ rail: false, pins: [] });
    const messy = encodeURIComponent(JSON.stringify({ rail: "yes", pins: ["/admin/posts", "/admin/posts", "https://evil.example/admin", "/account", 7, "/admin/<script>", ...Array.from({ length: 20 }, (_, i) => `/admin/p${i}`)], sections: { admin: true } }));
    expect(readNavPrefs(messy)).toEqual({ rail: false, pins: ["/admin/posts", ...Array.from({ length: 7 }, (_, i) => `/admin/p${i}`)] });
    // A cookie from before D-305 (parts and open items) keeps its pins and open group; the rest is ignored.
    const old = readNavPrefs(encodeURIComponent(JSON.stringify({ rail: false, pins: ["/admin/posts"], sections: { admin: true }, group: "editorial", open: ["/admin/calendar/settings"] })));
    expect(old).toEqual({ rail: false, pins: ["/admin/posts"], group: "editorial" });
    expect(readNavPrefs(encodeURIComponent(JSON.stringify({ group: "<x>" }))).group).toBeUndefined();
  });
});

describe("admin sidebar", () => {
  it("opens one group at a time, keeps all destinations available and remembers the open group in the cookie", () => {
    render();
    expect(currentLink()?.getAttribute("href")).toBe("/admin/backlinks");
    expect(header("seo").getAttribute("aria-expanded")).toBe("true");
    act(() => header("editorial").click());
    expect(list("editorial").hidden).toBe(false);
    expect(list("seo").hidden).toBe(true);
    expect(cookie().group).toBe("editorial");
    expect(list("editorial").querySelector('a[href="/admin/calendar"]')).toBeTruthy();
    expect(container.querySelectorAll("nav").length).toBe(1);
    expect(container.querySelector('a[href="/admin/somewhere-new"]')).toBeTruthy();
  });

  it("draws groups and direct links: one Calendar entry with its panels under it, and nothing that opens (D-447)", () => {
    render();
    expect(container.querySelectorAll("[data-group]").length).toBe(6);
    expect(container.querySelectorAll("[data-nav-item]").length).toBe(0);
    expect(container.querySelectorAll("[data-group] ul ul").length).toBe(0);
    // The Calendar, its Review queue panel and Editorial settings.
    expect(container.querySelectorAll('a[href^="/admin/calendar"]').length).toBe(3);
    expect(container.querySelectorAll('a[href="/admin/calendar"]').length).toBe(1);
    expect([...list("editorial").querySelectorAll("a[data-nav-sub]")].map((a) => a.getAttribute("href"))).toEqual(["/admin/calendar?panels=review", "/admin/content/sources"]);
    expect(container.querySelector('button[data-nav-fold="/admin/calendar"]')).not.toBeNull();
    expect(container.querySelector('a[href="/admin/calendar"]')!.hasAttribute("data-nav-sub")).toBe(false);
    expect(container.querySelector('[role="tablist"]')).toBeNull();
  });

  it("marks the Review queue current while one draft's review is open, and opens Editorial for it (D-447)", () => {
    pathname = "/admin/review/abc";
    render({ rail: false, pins: [], group: "seo" });
    expect(header("editorial").getAttribute("aria-expanded")).toBe("true");
    expect(currentLink()?.getAttribute("href")).toBe("/admin/calendar?panels=review");
    expect(currentLink()?.closest("[hidden]")).toBeNull();
  });

  it("draws a sub-page whose parent this person cannot see as an ordinary entry", () => {
    const { groups } = arrangeMenu([{ href: "/admin/review", label: "Review queue", section: "Editorial" }]);
    expect(groups[0]!.items[0]!.parent).toBeUndefined();
  });

  it("opens and folds an entry's sub-pages with the button beside it, and remembers the choice (D-321)", () => {
    const keywordSubs = () => [...list("seo").querySelectorAll<HTMLAnchorElement>('a[data-nav-under="/admin/keywords"]')];
    const shown = () => keywordSubs().filter((a) => !a.closest("[hidden]")).length;
    const fold = () => container.querySelector<HTMLButtonElement>('[data-group="seo"] button[data-nav-fold="/admin/keywords"]')!;
    // Elsewhere, an entry nobody touched keeps its sub-pages folded.
    render();
    expect(keywordSubs().length).toBe(1);
    expect(shown()).toBe(0);
    expect(fold().getAttribute("aria-expanded")).toBe("false");
    act(() => fold().click());
    expect(shown()).toBe(1);
    expect(fold().getAttribute("aria-expanded")).toBe("true");
    expect(cookie().subs).toEqual({ "/admin/keywords": true });
    act(() => fold().click());
    expect(shown()).toBe(0);
    expect(cookie().subs).toEqual({ "/admin/keywords": false });
    // Entries without sub-pages have no button.
    expect(container.querySelector('button[data-nav-fold="/admin/posts"]')).toBeNull();
  });

  it("shows an entry's sub-pages on the entry's own page until folded, and never hides the current sub-page (D-321)", () => {
    pathname = "/admin/keywords";
    render();
    const fold = () => container.querySelector<HTMLButtonElement>('button[data-nav-fold="/admin/keywords"]')!;
    expect(fold().getAttribute("aria-expanded")).toBe("true");
    act(() => fold().click());
    expect(container.querySelector('a[href="/admin/keywords/tracked"]')!.closest("[hidden]")).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    pathname = "/admin/keywords/tracked";
    render({ rail: false, pins: [], subs: { "/admin/keywords": false } });
    expect(currentLink()?.closest("[hidden]")).toBeNull();
    act(() => fold().click());
    expect(fold().getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps only well-formed sub-page choices from the cookie (D-321)", () => {
    const value = encodeURIComponent(JSON.stringify({ rail: false, pins: [], subs: { "/admin/calendar": true, "/admin/posts": false, "https://evil.example": true, "/admin/x?y=1": true, "/admin/media": "yes" } }));
    expect(readNavPrefs(value).subs).toEqual({ "/admin/calendar": true, "/admin/posts": false });
    expect(readNavPrefs(writeNavPrefs({ rail: false, pins: [], subs: { "/admin/system": true } })).subs).toEqual({ "/admin/system": true });
    expect(readNavPrefs(writeNavPrefs({ rail: false, pins: [] })).subs).toBeUndefined();
  });

  it("restores the open group from the cookie on a page outside them", () => {
    pathname = "/admin/somewhere-unknown";
    render({ rail: false, pins: [], group: "editorial" });
    expect(header("editorial").getAttribute("aria-expanded")).toBe("true");
  });

  it("moves between rows with the arrow keys and opens or closes with right and left", () => {
    render();
    act(() => header("editorial").click());
    const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
    header("editorial").focus();
    key(header("editorial"), "ArrowDown");
    expect(document.activeElement?.getAttribute("href")).toBe("/admin/calendar");
    key(document.activeElement!, "ArrowLeft");
    expect(document.activeElement).toBe(header("editorial"));
    key(header("editorial"), "ArrowLeft");
    expect(header("editorial").getAttribute("aria-expanded")).toBe("false");
    key(header("editorial"), "ArrowRight");
    expect(header("editorial").getAttribute("aria-expanded")).toBe("true");
  });

  it("opens the active group and closes the mobile drawer on navigation", () => {
    render();
    act(() => button("Menu").click());
    expect(button("Menu").getAttribute("aria-expanded")).toBe("true");
    pathname = "/admin/posts";
    render();
    expect(button("Menu").getAttribute("aria-expanded")).toBe("false");
    expect(header("editorial").getAttribute("aria-expanded")).toBe("true");
    expect(currentLink()?.getAttribute("href")).toBe("/admin/posts");
  });

  it("restores focus when closing the mobile drawer", () => {
    render();
    act(() => button("Menu").click());
    expect(document.activeElement).toBe(button("Close menu"));
    act(() => button("Close menu").click());
    expect(document.activeElement).toBe(button("Menu"));
  });

  it("filters the menu and opens the first match", () => {
    render();
    type("rank tracking");
    act(() => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(push).toHaveBeenCalledWith("/admin/keywords/tracked");
  });

  it("retains existing pins and records changes in the preference cookie", () => {
    render({ rail: true, pins: ["/admin/posts"] });
    expect(container.querySelector('a[href="/admin/posts"]')).toBeTruthy();
    act(() => button("Unpin Posts").click());
    expect(cookie().pins).toEqual([]);
  });

  it("renders the dashboard and the manual as links on the server", () => {
    const html = renderToStaticMarkup(<AdminSidebar items={ITEMS} role="admin" />);
    expect(html).toContain('href="/admin"');
    expect(html).toContain('href="/admin/user-manual"');
  });
});
