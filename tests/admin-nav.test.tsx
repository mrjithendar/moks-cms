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
const { arrangeMenu, currentOf, filterMenu, HELP_HREF, MENU_GROUPS, MENU_PLACES, NAV_PREFS_COOKIE, readNavPrefs, writeNavPrefs } = await import("@/lib/admin-menu");

// What the layout would list for an admin (a sample), plus a page the menu has never heard of.
const ITEMS: NavItem[] = [
  { href: "/admin", label: "Dashboard", section: "Overview" },
  { href: "/admin/user-manual", label: "User manual", section: "Overview" },
  { href: "/admin/posts", label: "Posts", section: "Content" },
  { href: "/admin/posts/new", label: "New post", section: "Content" },
  { href: "/admin/media", label: "Media", section: "Content" },
  { href: "/admin/categories", label: "Categories", section: "Content" },
  { href: "/admin/calendar", label: "Editorial calendar", section: "Editorial" },
  { href: "/admin/calendar/topics", label: "Topics", section: "Editorial" },
  { href: "/admin/review", label: "Review queue", badge: 3, section: "Editorial" },
  { href: "/admin/calendar/settings", label: "Editorial settings", section: "Editorial" },
  { href: "/admin/keywords", label: "Keywords", section: "SEO" },
  { href: "/admin/keywords?view=gaps", label: "Content gaps", section: "SEO" },
  { href: "/admin/backlinks", label: "Backlinks", section: "Insights" },
  { href: "/admin/search", label: "Search performance", section: "Insights" },
  { href: "/admin/comments", label: "Comments", badge: 4, section: "Community" },
  { href: "/admin/messages", label: "Messages", badge: 2, section: "Community" },
  { href: "/admin/bookings", label: "Bookings", section: "Community" },
  { href: "/admin/appearance", label: "Appearance", section: "Site settings" },
  { href: "/admin/appearance?section=theme", label: "Typography & colours", section: "Site settings" },
  { href: "/admin/automation/skills", label: "Skills", section: "Site settings" },
  // The Settings group, as lib/settings-areas.ts settingsMenuItems gives it to the layout (a sample of the categories).
  { href: "/admin/settings/general", label: "General settings", section: "Settings" },
  { href: "/admin/settings/integrations", label: "Integrations settings", section: "Settings" },
  { href: "/admin/somewhere-new", label: "Brand new page", section: "Operations" },
];

let container: HTMLDivElement;
let root: Root;
const header = (id: string) => container.querySelector<HTMLButtonElement>(`[data-group="${id}"] > button`)!;
const list = (id: string) => container.querySelector<HTMLUListElement>(`[data-group="${id}"] > ul`)!;
const currentLink = () => container.querySelector('a[aria-current="page"]');
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name)!;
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

describe("how the menu is arranged (lib/admin-menu.ts)", () => {
  it("puts pages into groups, in order, with their short names, sub-headings and badge totals", () => {
    const { sections, groups, help } = arrangeMenu(ITEMS);
    expect(groups.map((g) => g.id)).toEqual(["calendar", "posts", "keywords", "media", "comments", "seo", "dashboard", "appearance", "ai", "settings", "more-operations"]);
    // Two parts (D-164): content planning and SEO together, the running of the site apart.
    expect(sections.map((s) => [s.id, s.label, s.open, s.groups.map((g) => g.id)])).toEqual([
      ["editorial", "Editorial", true, ["calendar", "posts", "keywords", "media", "comments", "seo"]],
      ["admin", "Admin settings", false, ["dashboard", "appearance", "ai", "settings", "more-operations"]],
    ]);
    expect(sections.map((s) => s.badge)).toEqual([9, 0]);
    const by = Object.fromEntries(groups.map((g) => [g.id, g]));
    expect(by.calendar!.items.map((i) => [i.title, i.heading])).toEqual([["Calendar", undefined], ["Topics", undefined], ["Review queue", undefined], ["Settings", undefined]]);
    // Settings expands to its ten areas (D-211, KAN-60): a third level of the menu.
    const settings = by.calendar!.items.at(-1)!;
    expect(settings.children?.map((c) => [c.title, c.href])).toEqual([
      ["Calendar & connections", "/admin/calendar/settings?group=calendar"],
      ["Topic discovery", "/admin/calendar/settings?group=discovery"],
      ["Validation & planning", "/admin/calendar/settings?group=planning"],
      ["Research & writing", "/admin/calendar/settings?group=writing"],
      ["Images & media", "/admin/calendar/settings?group=media"],
      ["Publishing & approval", "/admin/calendar/settings?group=publishing"],
      ["Promotion", "/admin/calendar/settings?group=promotion"],
      ["Reports & history", "/admin/calendar/settings?group=reports"],
      ["Content defaults", "/admin/calendar/settings?group=content"],
      ["Library", "/admin/calendar/settings?group=library"],
    ]);
    expect(by.posts!.items.map((i) => i.title)).toEqual(["All posts", "Add new post", "Categories"]);
    expect(by.posts!.items.map((i) => i.label)).toEqual(["Posts", "New post", "Categories"]);
    expect(by.keywords!.items.map((i) => i.title)).toEqual(["Keyword opportunities", "Content gaps"]);
    // SEO tools: the content tools and what the site measures, a sub-heading on the first page under each.
    expect(by.seo!.label).toBe("SEO tools");
    expect(by.seo!.items.map((i) => [i.title, i.heading])).toEqual([["Search performance", "Traffic"], ["Backlinks", "Authority & health"]]);
    // What is left of AI & SEO: the flows and crews, in Admin settings.
    expect(by.ai!.label).toBe("AI & automation");
    expect(by.ai!.items.map((i) => [i.title, i.heading])).toEqual([["Skills", "Flows & crews"]]);
    expect(by.comments!.items.map((i) => i.title)).toEqual(["All comments", "Messages", "Bookings"]);
    expect(by.appearance!.items.map((i) => i.title)).toEqual(["Customise", "Typography & colours"]);
    expect(by.settings!.items.map((i) => i.title)).toEqual(["General", "Integrations"]); // every setting but the content ones, by category (no overview since D-169)
    expect([by.calendar!.badge, by.comments!.badge, by.media!.badge]).toEqual([3, 6, 0]);
    // The manual is help, drawn at the foot of the menu.
    expect(help?.href).toBe(HELP_HREF);
    expect(groups.flatMap((g) => g.items).some((i) => i.href === HELP_HREF)).toBe(false);
  });

  it("lists no content setting and no content or SEO page under Admin settings", () => {
    const admin = new Set(MENU_GROUPS.filter((g) => g.section === "admin").map((g) => g.id));
    const there = MENU_PLACES.filter(([, p]) => admin.has(p.group)).map(([href]) => href);
    for (const href of ["/admin/settings/editorial", "/admin/settings/content", "/admin/calendar/settings", "/admin/keywords", "/admin/search", "/admin/posts", "/admin/media", "/admin/comments", "/admin/technical"]) {
      expect(there, href).not.toContain(href);
    }
    expect(MENU_PLACES.filter(([href]) => href.startsWith("/admin/keywords")).every(([, p]) => p.group === "keywords")).toBe(true);
  });

  it("never loses a page it does not know: it gets a group named after its old category", () => {
    const more = arrangeMenu(ITEMS).groups.at(-1)!;
    expect(more).toMatchObject({ id: "more-operations", label: "Operations", icon: "more" });
    expect(more.items.map((i) => i.title)).toEqual(["Brand new page"]);
  });

  it("leaves out groups with nothing for this person, and calls Users “Your account” for someone without the Users page", () => {
    const author = arrangeMenu([
      { href: "/admin", label: "Dashboard", section: "Overview" },
      { href: "/admin/posts", label: "Posts", section: "Content" },
      { href: "/admin/profile", label: "Author profile", section: "Account" },
      { href: "/admin/api-keys", label: "API keys", section: "Account" },
    ]);
    expect(author.groups.map((g) => g.label)).toEqual(["Posts", "Dashboard", "Your account"]);
    expect(author.sections.map((s) => s.id)).toEqual(["editorial", "admin"]);
    expect(author.groups.at(-1)!.items.map((i) => i.title)).toEqual(["Profile", "API keys"]);
    expect(arrangeMenu([...ITEMS, { href: "/admin/users", label: "Users", section: "Site settings" }]).groups.find((g) => g.id === "users")?.label).toBe("Users");
  });

  it("knows a place for every page the admin layout lists, in a group that exists", async () => {
    const layout = readFileSync(path.resolve(__dirname, "../src/app/admin/layout.tsx"), "utf8");
    const { settingsMenuItems } = await import("@/lib/settings-areas");
    const listed = [...[...layout.matchAll(/href: "(\/admin[^"]*)"/g)].map((m) => m[1]!), ...settingsMenuItems({ seoAgent: true }).map((i) => i.href)];
    expect(listed.length).toBeGreaterThan(40);
    const placed = new Set(MENU_PLACES.map(([href]) => href));
    expect(listed.filter((href) => href !== HELP_HREF && !placed.has(href)), "pages without a place in lib/admin-menu.ts (they would show under their old category)").toEqual([]);
    const ids = new Set(MENU_GROUPS.map((g) => g.id));
    expect(MENU_PLACES.filter(([, place]) => !ids.has(place.group)).map(([href]) => href)).toEqual([]);
    expect(new Set(MENU_PLACES.map(([href]) => href)).size).toBe(MENU_PLACES.length);
    // And the other way: a place the layout never lists is a page nobody finds in the sidebar (D-183's Workflows and
    // Agents were placed but not listed).
    const shown = new Set(listed);
    expect(MENU_PLACES.map(([href]) => href).filter((href) => !shown.has(href)), "places in lib/admin-menu.ts that src/app/admin/layout.tsx never lists").toEqual([]);
  });

  it("the current page is the longest matching link, and a link with a query only matches that query", () => {
    expect(currentOf(ITEMS, "/admin/settings/integrations", new URLSearchParams("section=mcp"))?.label).toBe("Integrations settings");
    expect(currentOf(ITEMS, "/admin/settings")).toBeUndefined(); // it opens General (D-169)
    expect(currentOf(ITEMS, "/admin/automation/skills")?.label).toBe("Skills");
    expect(currentOf(ITEMS, "/admin")?.label).toBe("Dashboard");
    expect(currentOf(ITEMS, "/admin/posts/new")?.label).toBe("New post");
    expect(currentOf(ITEMS, "/admin/posts/8c1f")?.label).toBe("Posts");
    expect(currentOf(ITEMS, "/admin/appearance", new URLSearchParams("section=theme"))?.label).toBe("Typography & colours");
    expect(currentOf(ITEMS, "/admin/appearance", new URLSearchParams("section=footer"))?.label).toBe("Appearance");
    expect(currentOf(ITEMS, "/admin/appearance")?.label).toBe("Appearance");
    // Editorial → Settings: the area in the address is current, whichever way the address names it (D-211).
    const entries = arrangeMenu(ITEMS).groups.flatMap((g) => g.items);
    const at = (p: string, q = "") => currentOf(entries, p, new URLSearchParams(q))?.href;
    expect(at("/admin/calendar/settings", "group=writing")).toBe("/admin/calendar/settings?group=writing");
    expect(at("/admin/calendar/settings", "group=generation")).toBe("/admin/calendar/settings?group=writing");
    expect(at("/admin/calendar/settings", "section=comments")).toBe("/admin/calendar/settings?group=content");
    expect(at("/admin/calendar/settings")).toBe("/admin/calendar/settings?group=calendar");
    expect(at("/admin/content/topics")).toBe("/admin/calendar/settings?group=library");
    expect(at("/admin/content/sources/abc")).toBe("/admin/calendar/settings?group=library");
    expect(currentOf(ITEMS, "/admin/nowhere")).toBeUndefined();
    // The views of Keywords that the menu names (?view=), and the others under Keywords itself.
    expect(currentOf(ITEMS, "/admin/keywords", new URLSearchParams("view=gaps&days=90"))?.label).toBe("Content gaps");
    expect(currentOf(ITEMS, "/admin/keywords", new URLSearchParams("view=lost"))?.label).toBe("Keywords");
    expect(currentOf(ITEMS, "/admin/keywords/tracked")?.label).toBe("Keywords");
    expect(currentOf(ITEMS, "/admin/calendar/settings", new URLSearchParams("section=comments"))?.label).toBe("Editorial settings");
    // A page that is a tab of another (MENU_HOMES: content sources, topics and profiles under Settings → Library) marks that area (D-211).
    expect(currentOf(ITEMS, "/admin/content/sources")?.href).toBe("/admin/calendar/settings");
    expect(currentOf(ITEMS, "/admin/content/profiles/new")?.href).toBe("/admin/calendar/settings");
    expect(currentOf(ITEMS, "/admin/content/sourcesx")).toBeUndefined();
  });

  it("filters by every word typed, across names, short names, sub-headings and groups", () => {
    const menu = arrangeMenu(ITEMS);
    const found = (text: string) => filterMenu(menu, text).map((m) => m.entry.label);
    expect(found("back")).toEqual(["Backlinks"]);
    expect(found("add new")).toEqual(["New post"]);
    expect(found("traffic")).toEqual(["Search performance"]);
    expect(found("comments")).toEqual(["Comments", "Messages", "Bookings"]);
    expect(found("HELP")).toEqual(["User manual"]);
    expect(found("  ")).toEqual([]);
    expect(found("zzz")).toEqual([]);
    expect(filterMenu(menu, "back")[0]!.group).toBe("SEO tools");
    expect(found("gaps")).toEqual(["Content gaps"]);
    // Settings by its name and its part of the menu, and each of its areas.
    expect(found("settings editorial")[0]).toBe("Editorial settings");
    expect(found("settings editorial")).toHaveLength(11);
    expect(found("validation")).toEqual(["Settings: Validation & planning"]);
    expect(filterMenu(menu, "validation")[0]!.group).toMatch(/ → Settings$/);
    for (const area of ["Calendar & connections", "Topic discovery", "Research & writing", "Images & media", "Publishing & approval", "Reports & history", "Content defaults", "Library"]) {
      expect(found(area), area).toContain(`Settings: ${area}`);
    }
    expect(found("admin skills")).toEqual(["Skills"]);
  });

  it("reads the preferences cookie defensively", () => {
    expect(readNavPrefs(writeNavPrefs({ rail: true, pins: ["/admin/posts", "/admin/appearance?section=theme"] }))).toEqual({ rail: true, pins: ["/admin/posts", "/admin/appearance?section=theme"], sections: {} });
    expect(readNavPrefs(writeNavPrefs({ rail: false, pins: [], sections: { admin: true, editorial: false } }))).toEqual({ rail: false, pins: [], sections: { admin: true, editorial: false } });
    for (const bad of [undefined, null, "", "not json", "%7B", encodeURIComponent("[1,2]"), encodeURIComponent('"x"'), "x".repeat(3000)]) expect(readNavPrefs(bad), String(bad)).toEqual({ rail: false, pins: [], sections: {} });
    const messy = encodeURIComponent(JSON.stringify({ rail: "yes", pins: ["/admin/posts", "/admin/posts", "https://evil.example/admin", "/account", 7, "/admin/<script>", ...Array.from({ length: 20 }, (_, i) => `/admin/p${i}`)], sections: { admin: true, editorial: "no", other: true } }));
    expect(readNavPrefs(messy)).toEqual({ rail: false, pins: ["/admin/posts", ...Array.from({ length: 7 }, (_, i) => `/admin/p${i}`)], sections: { admin: true } });
    expect(readNavPrefs(encodeURIComponent(JSON.stringify({ sections: [true] }))).sections).toEqual({});
    // The open group and the open items with children (D-211): only known ones are kept.
    const kept = readNavPrefs(writeNavPrefs({ rail: false, pins: [], group: "editorial", open: ["/admin/calendar/settings"] }));
    expect([kept.group, kept.open]).toEqual(["editorial", ["/admin/calendar/settings"]]);
    const odd = readNavPrefs(encodeURIComponent(JSON.stringify({ group: "<x>", open: ["/admin/posts", "/admin/calendar/settings", 3] })));
    expect([odd.group, odd.open]).toEqual([undefined, ["/admin/calendar/settings"]]);
  });
});

describe("admin sidebar", () => {
  it("opens one group at a time, keeps all destinations available and remembers the open group in the cookie", () => {
    render();
    expect(currentLink()?.getAttribute("href")).toBe("/admin/backlinks");
    expect(header("insights").getAttribute("aria-expanded")).toBe("true");
    act(() => header("editorial").click());
    expect(list("editorial").hidden).toBe(false);
    expect(list("insights").hidden).toBe(true);
    expect(cookie().group).toBe("editorial");
    expect(list("editorial").querySelector('a[href="/admin/review"]')).toBeTruthy();
    expect(container.querySelectorAll("nav").length).toBe(1);
    expect(container.querySelector('a[href="/admin/somewhere-new"]')).toBeTruthy();
  });

  it("expands Settings to its ten areas, a third level, and remembers it in the cookie (D-211)", () => {
    render();
    act(() => header("editorial").click());
    const settings = list("editorial").querySelector<HTMLButtonElement>("button[data-nav-item]")!;
    expect(settings.textContent).toContain("Settings");
    expect(settings.getAttribute("aria-expanded")).toBe("false");
    const children = container.querySelector<HTMLUListElement>(`#${settings.getAttribute("aria-controls")}`)!;
    expect(children.hidden).toBe(true);
    act(() => settings.click());
    expect(settings.getAttribute("aria-expanded")).toBe("true");
    expect(children.hidden).toBe(false);
    expect(children.querySelectorAll("a").length).toBe(10);
    expect(children.querySelector('a[href="/admin/calendar/settings?group=library"]')?.textContent).toContain("Library");
    expect(cookie().open).toEqual(["/admin/calendar/settings"]);
    act(() => settings.click());
    expect(children.hidden).toBe(true);
    expect(cookie().open ?? []).toEqual([]);
  });

  it("opens the branch that holds the current page by itself", () => {
    pathname = "/admin/calendar/settings";
    search = "group=media";
    render({ rail: false, pins: [], sections: {}, group: "insights" });
    expect(header("editorial").getAttribute("aria-expanded")).toBe("true");
    const settings = list("editorial").querySelector<HTMLButtonElement>("button[data-nav-item]")!;
    expect(settings.getAttribute("aria-expanded")).toBe("true");
    expect(currentLink()?.getAttribute("href")).toBe("/admin/calendar/settings?group=media");
    pathname = "/admin/content/profiles";
    search = "";
    render();
    expect(currentLink()?.getAttribute("href")).toBe("/admin/calendar/settings?group=library");
  });

  it("restores the open group and Settings from the cookie on a page outside them", () => {
    pathname = "/admin/somewhere-unknown";
    render({ rail: false, pins: [], sections: {}, group: "editorial", open: ["/admin/calendar/settings"] });
    expect(header("editorial").getAttribute("aria-expanded")).toBe("true");
    expect(list("editorial").querySelector("button[data-nav-item]")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("carries the open group kept in this browser's storage before D-211 over to the cookie, once", () => {
    pathname = "/admin/somewhere-unknown";
    localStorage.setItem("admin-nav-open-v3", "content");
    render();
    expect(localStorage.getItem("admin-nav-open-v3")).toBeNull();
    expect(cookie().group).toBe("content");
    expect(header("content").getAttribute("aria-expanded")).toBe("true");
  });

  it("moves between rows with the arrow keys and opens or closes with right and left", () => {
    render();
    act(() => header("editorial").click());
    const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
    const settings = list("editorial").querySelector<HTMLButtonElement>("button[data-nav-item]")!;
    settings.focus();
    key(settings, "ArrowRight");
    expect(settings.getAttribute("aria-expanded")).toBe("true");
    key(settings, "ArrowDown");
    expect(document.activeElement?.getAttribute("href")).toBe("/admin/calendar/settings?group=calendar");
    key(document.activeElement!, "ArrowLeft");
    expect(document.activeElement).toBe(settings);
    key(settings, "ArrowLeft");
    expect(settings.getAttribute("aria-expanded")).toBe("false");
    key(settings, "ArrowUp");
    expect(document.activeElement?.getAttribute("href")).toBe("/admin/review");
    key(header("editorial"), "ArrowLeft");
    expect(header("editorial").getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the active group and closes the mobile drawer on navigation", () => {
    render();
    act(() => button("Menu").click());
    expect(button("Menu").getAttribute("aria-expanded")).toBe("true");
    pathname = "/admin/posts";
    render();
    expect(button("Menu").getAttribute("aria-expanded")).toBe("false");
    expect(header("content").getAttribute("aria-expanded")).toBe("true");
    expect(currentLink()?.getAttribute("href")).toBe("/admin/posts");
  });

  it("restores focus when closing the mobile drawer", () => {
    render();
    act(() => button("Menu").click());
    expect(document.activeElement).toBe(button("Close menu"));
    act(() => button("Close menu").click());
    expect(document.activeElement).toBe(button("Menu"));
  });

  it("preserves query-specific highlighting and search", () => {
    pathname = "/admin/appearance";
    search = "section=theme";
    render();
    expect(currentLink()?.getAttribute("href")).toBe("/admin/appearance?section=theme");
    type("search performance");
    act(() => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(push).toHaveBeenCalledWith("/admin/search");
  });

  it("retains existing pins and records changes in the preference cookie", () => {
    render({ rail: true, pins: ["/admin/posts"] });
    expect(container.querySelector('a[href="/admin/posts"]')).toBeTruthy();
    act(() => button("Unpin Posts").click());
    expect(cookie().pins).toEqual([]);
  });

  it("renders direct dashboard and help links on the server", () => {
    const html = renderToStaticMarkup(<AdminSidebar items={ITEMS} role="admin" />);
    expect(html).toContain('href="/admin"');
    expect(html).toContain('href="/admin/user-manual"');
  });
});
