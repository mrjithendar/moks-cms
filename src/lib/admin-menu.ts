/**
 * How the admin menu is arranged (components/admin/AdminNav.tsx draws it).
 *
 * `app/admin/layout.tsx` still decides WHICH pages a person may see (their role) and counts the badges; this file
 * decides WHERE each page sits: its part of the menu, its top-level group, its order and the short name it has inside
 * the group. A page the layout lists but this file does not know is not lost: it lands in a group named after its old
 * category, at the end of Admin settings, so adding a page never needs a change here to be reachable.
 *
 * Pure and dependency-free: the layout (server), the menu (browser) and the tests all import it. The Settings group is
 * lib/settings-areas.ts's categories (also pure).
 */

import { areaOfQuery, CONTENT_SETTINGS_GROUPS, contentSettingsGroupHref, libraryPageOf } from "./content-settings";
import { CALENDAR_SETTINGS_PATH, SETTINGS_CATEGORIES, settingsCategoryHref, settingsGroupMeta, settingsKeptInCalendar } from "./settings-areas";

export type NavItem = { href: string; label: string; badge?: number; section: string; exact?: boolean };

export type MenuIconName =
  | "dashboard"
  | "posts"
  | "editorial"
  | "keywords"
  | "media"
  | "pages"
  | "comments"
  | "inbox"
  | "billing"
  | "ai"
  | "insights"
  | "practice"
  | "appearance"
  | "users"
  | "tools"
  | "settings"
  | "help"
  | "pin"
  | "plug"
  | "more"
  // Editorial → Settings groups (lib/content-settings.ts).
  | "search"
  | "send"
  | "megaphone"
  | "history"
  | "rss"
  | "tag"
  | "profile"
  // Admin settings groups (lib/settings-areas.ts, D-169).
  | "shield";

export type MenuSectionId = "editorial" | "admin";

type SectionDef = {
  id: MenuSectionId;
  label: string;
  /** Open until the person closes it (their choice is kept in the preferences cookie, NavPrefs.sections). */
  open: boolean;
};

/**
 * The two parts of the menu (owner, 2026-12-04, D-164: "content planning and SEO live together; admin configuration
 * stays separate"). Editorial calendar is where content is planned, written and measured, and it is open; Admin
 * settings is how the site and the admin are run, and it is closed until opened. Each is a heading that opens and
 * closes its groups; the part holding the current page is opened when a person goes there.
 */
export const MENU_SECTIONS: SectionDef[] = [
  { id: "editorial", label: "Editorial", open: true },
  { id: "admin", label: "Admin settings", open: false },
];

type GroupDef = {
  id: string;
  label: string;
  icon: MenuIconName;
  section: MenuSectionId;
  /** The group's name for someone who cannot see `unless` (authors have a profile but no Users page). */ alt?: { unless: string; label: string };
};

/**
 * Top-level groups, in menu order within their part (D-164). Editorial calendar: the calendar first, then Posts,
 * Keywords, Media, Pages, Comments and the SEO tools; every content setting is in the calendar (Calendar → Content
 * settings), none under Admin settings. Admin settings: Dashboard, Users, Billing, Appearance, Tools, AI & automation
 * (the SEO agent's flows and crews: it was "AI & SEO" until its SEO pages moved to the calendar), Settings and
 * Practice. Every group opens a submenu, even one with a single page.
 */
export const MENU_GROUPS: GroupDef[] = [
  { id: "calendar", label: "Calendar", icon: "editorial", section: "editorial" },
  { id: "posts", label: "Posts", icon: "posts", section: "editorial" },
  // Keyword opportunities and its views (Search Console queries): drawn only while the SEO agent module is set up.
  { id: "keywords", label: "Keywords", icon: "keywords", section: "editorial" },
  { id: "media", label: "Media", icon: "media", section: "editorial" },
  { id: "pages", label: "Pages", icon: "pages", section: "editorial" },
  { id: "comments", label: "Comments", icon: "comments", section: "editorial" },
  // Content recommendations, audits, links, search and traffic data, authority and health: the SEO agent module too.
  { id: "seo", label: "SEO tools", icon: "insights", section: "editorial" },

  { id: "dashboard", label: "Dashboard", icon: "dashboard", section: "admin" },
  { id: "users", label: "Users", icon: "users", section: "admin", alt: { unless: "/admin/users", label: "Your account" } },
  { id: "billing", label: "Billing", icon: "billing", section: "admin" },
  { id: "appearance", label: "Appearance", icon: "appearance", section: "admin" },
  { id: "tools", label: "Tools", icon: "tools", section: "admin" },
  // The SEO agent's flows, crews, runs, models and index (no Newsroom since 2026-11-21, no jobs since 2026-11-23).
  // Drawn only while the SEO agent module is set up (lib/modules.ts menuForModules, D-100).
  { id: "ai", label: "AI & automation", icon: "ai", section: "admin" },
  { id: "settings", label: "Settings", icon: "settings", section: "admin" },
  { id: "practice", label: "Practice", icon: "practice", section: "admin" },
];

type Place = { group: string; /** Name inside the group, when the page's own label would repeat the group's. */ title?: string; /** Sub-heading above this page and the ones after it in the group, up to the next heading. */ heading?: string };

/** Every known page: its group, and (by position here) its order within the group. */
export const MENU_PLACES: [href: string, place: Place][] = [
  // Editorial → the calendar's pages, flat (D-211, KAN-60): the calendar, its topics, pipeline and results, the review
  // queue and promotion, then Settings, which opens in the menu to its ten areas (MENU_CHILDREN). The connected calendar
  // is an area of Settings since D-211 (it was a page of its own here, D-186).
  ["/admin/calendar", { group: "calendar", title: "Calendar" }],
  ["/admin/calendar/topics", { group: "calendar", title: "Topics" }],
  ["/admin/calendar/discovery", { group: "calendar", title: "Discovery" }],
  ["/admin/calendar/pipeline", { group: "calendar", title: "Pipeline" }],
  ["/admin/calendar/results", { group: "calendar", title: "Results" }],
  ["/admin/review", { group: "calendar", title: "Review queue" }],
  ["/admin/promotion", { group: "calendar", title: "Promotion" }],
  [CALENDAR_SETTINGS_PATH, { group: "calendar", title: "Settings" }],

  // Posts, as in WordPress.
  ["/admin/posts", { group: "posts", title: "All posts" }],
  ["/admin/posts/new", { group: "posts", title: "Add new post" }],
  ["/admin/categories", { group: "posts" }],
  ["/admin/tags", { group: "posts" }],

  // Keyword opportunities and the views people look for by name (the page's own tabs, ?view=).
  ["/admin/keywords", { group: "keywords", title: "Keyword opportunities" }],
  ["/admin/keywords?view=striking", { group: "keywords", title: "Striking distance" }],
  ["/admin/keywords?view=gaps", { group: "keywords", title: "Content gaps" }],
  ["/admin/keywords?view=cannibalization", { group: "keywords", title: "Cannibalization" }],
  ["/admin/keywords/tracked", { group: "keywords", title: "Tracked keywords" }],

  ["/admin/media", { group: "media", title: "Library" }],
  ["/admin/media/generate", { group: "media", title: "Generate" }],

  ["/admin/pages", { group: "pages", title: "All pages" }],
  ["/admin/pages/new", { group: "pages", title: "Add new page" }],
  ["/admin/appearance?section=hireMe", { group: "pages" }],

  // Comments, and the other things people send: messages and bookings.
  ["/admin/comments", { group: "comments", title: "All comments" }],
  ["/admin/messages", { group: "comments" }],
  ["/admin/bookings", { group: "comments" }],

  // The SEO tools that were under AI & SEO: what to improve in the content, then what the site measures.
  ["/admin/recommendations", { group: "seo", heading: "Content" }],
  ["/admin/content-audit", { group: "seo" }],
  ["/admin/links", { group: "seo" }],
  ["/admin/content/analytics", { group: "seo" }],
  ["/admin/search", { group: "seo", heading: "Traffic" }],
  ["/admin/analytics", { group: "seo" }],
  ["/admin/page-insights", { group: "seo" }],
  ["/admin/reports", { group: "seo", title: "SEO-AI reports" }],
  ["/admin/technical", { group: "seo", heading: "Authority & health" }],
  ["/admin/backlinks", { group: "seo" }],
  ["/admin/ai-visibility", { group: "seo" }],
  ["/admin/redirects", { group: "seo" }],

  ["/admin", { group: "dashboard", title: "Home" }],

  ["/admin/users", { group: "users", title: "All users" }],
  ["/admin/privacy", { group: "users" }],
  ["/admin/profile", { group: "users", title: "Profile" }],
  ["/admin/api-keys", { group: "users" }],

  ["/admin/invoices", { group: "billing" }],
  ["/admin/payments", { group: "billing" }],

  ["/admin/appearance", { group: "appearance", title: "Customise" }],
  ["/admin/appearance?section=navigation", { group: "appearance", title: "Menus" }],
  ["/admin/appearance?section=homepage", { group: "appearance", title: "Homepage" }],
  ["/admin/appearance?section=theme", { group: "appearance", title: "Typography & colours" }],

  // Tools, as in WordPress: site health first, then import/export and the data tools, then the records.
  ["/admin/system", { group: "tools", title: "Site health" }],
  ["/admin/cache", { group: "tools" }],
  ["/admin/backups", { group: "tools", title: "Backups" }],
  ["/admin/export", { group: "tools", title: "Export & import" }],
  ["/admin/sync", { group: "tools" }],
  ["/admin/database", { group: "tools" }],
  ["/admin/audit", { group: "tools" }],

  // The flows (content flows, custom and built-in) and the crews they run, their runs, the models and data. No jobs
  // since 2026-11-23: a crew job is a content flow, under Flows. Its settings are in Settings since 2026-11-26.
  ["/admin/crewai", { group: "ai", title: "CrewAI console", heading: "Flows & crews" }],
  ["/admin/crewai/workflows", { group: "ai", title: "Workflows" }],
  ["/admin/crewai/flows", { group: "ai", title: "Flows" }],
  ["/admin/crewai/runs", { group: "ai", title: "Runs" }],
  ["/admin/crewai/agents", { group: "ai", title: "Agents" }],
  ["/admin/crewai/crews", { group: "ai", title: "Crews" }],
  ["/admin/crewai/reports", { group: "ai", title: "CrewAI reports" }],
  ["/admin/crewai/categories", { group: "ai", title: "Categories" }],
  ["/admin/automation/skills", { group: "ai" }],
  ["/admin/crewai/config", { group: "ai", title: "Configuration" }],
  ["/admin/models", { group: "ai", heading: "Models & data" }],
  ["/admin/article-index", { group: "ai" }],

  // Settings: every category of Admin settings (lib/settings-areas.ts), under the headings of its navigation, except
  // the content settings, which are the calendar's (Editorial → Settings, D-164, D-211). No overview since D-169:
  // /admin/settings opens General.
  ...SETTINGS_CATEGORIES.filter((c) => !settingsKeptInCalendar(c.id)).map((c, i, list): [string, Place] => {
    const firstInGroup = i === 0 || list[i - 1]!.group !== c.group;
    return [settingsCategoryHref(c.id), { group: "settings", title: c.label, ...(firstInGroup ? { heading: settingsGroupMeta(c.group).label } : {}) }];
  }),

  ["/admin/practice", { group: "practice" }],
];

/**
 * Menu items that open in the menu to pages of their own (D-211, KAN-60): Editorial → Settings lists its ten areas
 * (lib/content-settings.ts), so the settings page needs no navigation of its own. A child is shown to whoever may see
 * its parent.
 */
export const MENU_CHILDREN: Record<string, { href: string; title: string }[]> = {
  [CALENDAR_SETTINGS_PATH]: CONTENT_SETTINGS_GROUPS.map((g) => ({ href: contentSettingsGroupHref(g), title: g.label })),
};

/** The manual is help, not a place to work: it is drawn at the foot of the menu, outside the groups. */
export const HELP_HREF = "/admin/user-manual";

/** A page as the menu shows it: `title` inside its group, `label` (its full name) where there is no group around it. */
export type MenuEntry = NavItem & { title: string; heading?: string; /** Pages it opens to in the menu (MENU_CHILDREN). */ children?: MenuEntry[] };
export type MenuGroup = { id: string; label: string; icon: MenuIconName; items: MenuEntry[]; badge: number; section: MenuSectionId };
/** A part of the menu with the groups this person may see; `open` is whether it starts open (SectionDef.open). */
export type MenuSection = { id: MenuSectionId; label: string; groups: MenuGroup[]; badge: number; open: boolean };
export type Menu = { sections: MenuSection[]; groups: MenuGroup[]; help: MenuEntry | null };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The sub-heading each page sits under: its own, or the nearest one above it in the same group. */
function headings(): Map<string, string> {
  const last = new Map<string, string>();
  const out = new Map<string, string>();
  for (const [href, p] of MENU_PLACES) {
    if (p.heading) last.set(p.group, p.heading);
    const h = last.get(p.group);
    if (h) out.set(href, h);
  }
  return out;
}

/** Put the pages a person may see into groups, and the groups into the two parts. Empty groups and parts are left out. */
export function arrangeMenu(items: NavItem[]): Menu {
  const order = new Map(MENU_PLACES.map(([href], i) => [href, i]));
  const under = headings();
  const place = new Map(MENU_PLACES);
  const byGroup = new Map<string, MenuEntry[]>();
  const extra = new Map<string, { label: string; items: MenuEntry[] }>();
  let help: MenuEntry | null = null;

  for (const item of items) {
    if (item.href === HELP_HREF) {
      help = { ...item, title: item.label };
      continue;
    }
    const p = place.get(item.href);
    if (p) {
      const list = byGroup.get(p.group) ?? [];
      const kids = MENU_CHILDREN[item.href];
      list.push({ ...item, title: p.title ?? item.label, ...(kids ? { children: kids.map((k) => ({ href: k.href, label: `${p.title ?? item.label}: ${k.title}`, title: k.title, section: item.section })) } : {}) });
      byGroup.set(p.group, list);
    } else {
      const id = `more-${slug(item.section) || "pages"}`;
      const group = extra.get(id) ?? { label: item.section || "More", items: [] };
      group.items.push({ ...item, title: item.label });
      extra.set(id, group);
    }
  }

  const total = (list: { badge?: number }[]) => list.reduce((n, i) => n + (i.badge ?? 0), 0);
  const groups: MenuGroup[] = [];
  for (const def of MENU_GROUPS) {
    const list = byGroup.get(def.id);
    if (!list || list.length === 0) continue;
    list.sort((a, b) => (order.get(a.href) ?? 0) - (order.get(b.href) ?? 0));
    // A heading is drawn above the first page a person can see under it, so it survives when the page that
    // declares it is not theirs to see.
    let shown: string | undefined;
    for (const entry of list) {
      const h = under.get(entry.href);
      if (h && h !== shown) entry.heading = h;
      shown = h ?? shown;
    }
    const label = def.alt && !list.some((i) => i.href === def.alt?.unless) ? def.alt.label : def.label;
    groups.push({ id: def.id, label, icon: def.icon, items: list, badge: total(list), section: def.section });
  }
  // Pages without a place: after the known groups, in Admin settings.
  for (const [id, g] of extra) groups.push({ id, label: g.label, icon: "more", items: g.items, badge: total(g.items), section: "admin" });

  const sections: MenuSection[] = MENU_SECTIONS.map((s) => {
    const own = groups.filter((g) => g.section === s.id);
    return { id: s.id, label: s.label, groups: own, badge: own.reduce((n, g) => n + g.badge, 0), open: s.open };
  }).filter((s) => s.groups.length > 0);
  return { sections, groups: sections.flatMap((s) => s.groups), help };
}

// --- Which page is the current one ----------------------------------------------------------------------------------

type Query = { get(name: string): string | null } | null | undefined;

/**
 * How well a menu link fits the address: -1 when it does not. A link with a query (?section=theme) fits only that
 * exact page and query, and then beats the plain link to the same page; otherwise the longest path wins, so
 * /admin/automation/skills does not also light up Automation.
 */
function fit(item: NavItem, pathname: string, query: Query): number {
  const [path = "", search = ""] = item.href.split("?");
  const onPath = item.exact || path === "/admin" ? pathname === path : pathname === path || pathname.startsWith(`${path}/`);
  if (!onPath) return -1;
  if (!search) return path.length * 2;
  if (pathname !== path || !query) return -1;
  for (const [k, v] of new URLSearchParams(search)) if (query.get(k) !== v) return -1;
  return path.length * 2 + 1;
}

/**
 * Pages that belong to another page instead of being menu entries: while one is open, the menu marks its home as
 * current. The Library's record pages (Content sources, Topic categories, Writing & image profiles) are Settings →
 * Library (D-211). (The old Connected calendar address redirects to Settings → Calendar & connections.)
 */
export const MENU_HOMES: [path: string, home: string][] = [
  ...["/admin/content/sources", "/admin/content/topics", "/admin/content/profiles"].map((p): [string, string] => [p, `${CALENDAR_SETTINGS_PATH}?group=library`]),
];

/**
 * The address as the menu reads it: on Editorial → Settings, `?group=` is the area it shows even when the address
 * names only a section (`?section=`), an old group id or nothing (lib/content-settings.ts areaOfQuery), so the area's
 * menu entry is current.
 */
function menuQuery(pathname: string, query: Query): Query {
  if (pathname !== CALENDAR_SETTINGS_PATH) return query;
  const area = areaOfQuery((k) => query?.get(k)).id;
  return { get: (k: string) => (k === "group" ? area : (query?.get(k) ?? null)) };
}

/**
 * The one current page among `items` (and their children), or undefined when the address is none of them (nor a page
 * that belongs to one: MENU_HOMES). A child that fits beats its parent.
 */
export function currentOf<T extends NavItem & { children?: T[] }>(items: T[], pathname: string, query?: Query): T | undefined {
  const all = items.flatMap((i) => [i, ...(i.children ?? [])]);
  const q = menuQuery(pathname, query);
  let best: T | undefined;
  let bestFit = -1;
  for (const item of all) {
    const f = fit(item, pathname, q);
    if (f > bestFit) {
      best = item;
      bestFit = f;
    }
  }
  if (best) return best;
  const home = MENU_HOMES.find(([path]) => pathname === path || pathname.startsWith(`${path}/`))?.[1] ?? (libraryPageOf(pathname) ? `${CALENDAR_SETTINGS_PATH}?group=library` : undefined);
  if (!home) return undefined;
  return all.find((i) => i.href === home) ?? all.find((i) => i.href === home.split("?")[0]);
}

// --- Filter ---------------------------------------------------------------------------------------------------------

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

export type MenuMatch = { entry: MenuEntry; group: string };

/** Pages whose name, in-group name, sub-heading, group or part of the menu contains every word typed. */
export function filterMenu(menu: Menu, text: string): MenuMatch[] {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const out: MenuMatch[] = [];
  const part = new Map(MENU_SECTIONS.map((s) => [s.id, s.label]));
  for (const g of menu.groups) {
    let heading = "";
    for (const entry of g.items) {
      heading = entry.heading ?? heading;
      const hay = fold(`${entry.label} ${entry.title} ${g.label} ${heading} ${part.get(g.section) ?? ""}`);
      if (words.every((w) => hay.includes(w))) out.push({ entry, group: g.label });
      for (const child of entry.children ?? []) {
        const childHay = fold(`${child.title} ${entry.title} ${entry.label} ${g.label} ${part.get(g.section) ?? ""}`);
        if (words.every((w) => childHay.includes(w))) out.push({ entry: child, group: `${g.label} → ${entry.title}` });
      }
    }
  }
  if (menu.help && words.every((w) => fold(`${menu.help?.label ?? ""} help`).includes(w))) out.push({ entry: menu.help, group: "Help" });
  return out;
}

// --- What a person chose: the narrow menu, the open parts and their pinned pages ---------------------------------------

/** Kept in one small cookie (path /admin), so the server draws the menu as it was left: no jump after the page loads. */
export const NAV_PREFS_COOKIE = "admin_nav";
export const MAX_PINS = 8;
/**
 * `sections`: the parts of the menu a person opened (true) or closed (false); a part not in it is as MENU_SECTIONS says.
 * `group`: the sidebar group (components/admin/AdminNav.tsx) a person left open, or null when they closed it; the
 * group holding the current page opens anyway. `open`: the items with children (MENU_CHILDREN) a person opened (D-211).
 */
export type NavPrefs = { rail: boolean; pins: string[]; sections?: Partial<Record<MenuSectionId, boolean>>; group?: string | null; open?: string[] };

const PIN = /^\/admin(\/[A-Za-z0-9_-]+)*(\?[A-Za-z0-9_=&-]+)?$/;
const SECTION_IDS = new Set<string>(MENU_SECTIONS.map((s) => s.id));
const GROUP_ID = /^[a-z][a-z0-9-]{0,40}$/;

/** Read the cookie's value. Anything unexpected (it is sent by the browser, so it can be anything) is dropped. */
export function readNavPrefs(value: string | null | undefined): NavPrefs {
  const none: NavPrefs = { rail: false, pins: [], sections: {} };
  if (!value || value.length > 2000) return none;
  try {
    const v = JSON.parse(decodeURIComponent(value)) as { rail?: unknown; pins?: unknown; sections?: unknown; group?: unknown; open?: unknown } | null;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return none;
    const pins = Array.isArray(v.pins) ? [...new Set(v.pins.filter((p): p is string => typeof p === "string" && p.length <= 100 && PIN.test(p)))].slice(0, MAX_PINS) : [];
    const raw = typeof v.sections === "object" && v.sections !== null && !Array.isArray(v.sections) ? (v.sections as Record<string, unknown>) : {};
    const sections = Object.fromEntries(Object.entries(raw).filter(([k, open]) => SECTION_IDS.has(k) && typeof open === "boolean")) as NavPrefs["sections"];
    const group = v.group === null ? null : typeof v.group === "string" && GROUP_ID.test(v.group) ? v.group : undefined;
    const open = Array.isArray(v.open) ? [...new Set(v.open.filter((h): h is string => typeof h === "string" && h in MENU_CHILDREN))] : [];
    return { rail: v.rail === true, pins, sections, ...(group !== undefined ? { group } : {}), ...(open.length ? { open } : {}) };
  } catch {
    return none;
  }
}

/** The cookie's value for `prefs`. */
export const writeNavPrefs = (prefs: NavPrefs): string =>
  encodeURIComponent(
    JSON.stringify({
      rail: prefs.rail,
      pins: prefs.pins.slice(0, MAX_PINS),
      ...(prefs.sections && Object.keys(prefs.sections).length > 0 ? { sections: prefs.sections } : {}),
      ...(prefs.group !== undefined ? { group: prefs.group } : {}),
      ...(prefs.open?.length ? { open: prefs.open } : {}),
    }),
  );
