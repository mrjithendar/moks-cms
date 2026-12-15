/**
 * How the admin menu is arranged (components/admin/AdminNav.tsx draws it).
 *
 * `app/admin/layout.tsx` still decides WHICH pages a person may see (their role) and counts the badges; this file
 * decides WHERE each page sits: its group, its order and the short name it has inside the group. A page the layout
 * lists but this file does not know is not lost: it lands in a group named after its old category, after the known
 * groups, so adding a page never needs a change here to be reachable.
 *
 * Since D-305 (the admin redesign, phase 2) the menu is five groups and nothing else: Overview, Editorial, SEO
 * intelligence, AI & automation and Administration. Only a group opens; every entry in it is a direct link to a page.
 * An entry's own pages are entries too (`parent`), drawn indented right under it, one
 * level deep: the Calendar's first (D-315, the owner's request), then every group's (D-316 to D-320). Since D-322 a
 * sub-entry can have sub-entries of its own (Calendar → Promotion → its views, Media → History → Images and Videos),
 * drawn one step further in; that is the deepest the menu goes. Views that were tabs or a Show filter on a page (Posts'
 * statuses, Comments', Messages' and Bookings' filters, Pages' trash) are sub-entries too, as links with a query. A sub-entry
 * whose parent this person cannot see stands on its own. A button beside an entry opens and folds its sub-entries
 * (D-321, `subsShown`). No horizontal tabs. Views that are not pages of their own
 * (the keyword views, Appearance's sections, the other settings categories) are chosen on the page.
 *
 * Pure and dependency-free: the layout (server), the menu (browser) and the tests all import it.
 */

import { libraryPageOf } from "./content-settings";
import { PROMOTION_VIEWS, promotionViewHref } from "./editorial/calendar-address-keys";
import { BOOKING_VIEWS, COMMENT_VIEWS, MEDIA_HISTORY_VIEWS, MESSAGE_VIEWS, mediaHistoryHref, PAGES_TRASH_HREF, POST_VIEWS, postsViewHref, profilesHref } from "./admin-views";
import { CALENDAR_SETTINGS_PATH, editorialSettingsPagePath, settingsCategoryHref, settingsPartHref, type SettingsCategoryId } from "./settings-areas";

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

type GroupDef = {
  id: string;
  label: string;
  icon: MenuIconName;
  /** The group's name for someone who cannot see `unless` (authors have a profile but no Users page). */ alt?: { unless: string; label: string };
};

/**
 * The five groups, in menu order (D-305, from the owner's spec "Admin Navigation and Editorial Workspace Redesign").
 * Ids are what lib/modules.ts names when a module owns a group (the SEO agent owns SEO intelligence and AI & automation).
 */
export const MENU_GROUPS: GroupDef[] = [
  { id: "overview", label: "Overview", icon: "dashboard" },
  { id: "editorial", label: "Editorial", icon: "editorial" },
  { id: "seo", label: "SEO intelligence", icon: "insights" },
  { id: "ai", label: "AI & automation", icon: "ai" },
  { id: "admin", label: "Administration", icon: "settings", alt: { unless: "/admin/users", label: "Your account" } },
];

/** The Admin settings categories that are menu entries of their own (D-305); the others are chosen on the settings page. */
export const SETTINGS_IN_MENU: readonly SettingsCategoryId[] = ["general", "integrations", "email", "security", "ai-seo"];

type Place = {
  group: string;
  /** Name inside the group, when the page's own label is longer or older. */ title?: string;
  /** The entry this one is drawn under, indented (D-315 for the Calendar, D-316 to D-320 for the other groups). */ parent?: string;
};

/** The manual is in Overview (D-305; it was drawn at the foot of the menu before). */
export const HELP_HREF = "/admin/user-manual";

/** Every page in the menu: its group, and (by position here) its order within the group. */
export const MENU_PLACES: [href: string, place: Place][] = [
  // Overview (D-320): the Dashboard with Search & traffic under it, the User manual (its guides) with FAQs and the
  // Settings reference under it.
  ["/admin", { group: "overview", title: "Dashboard" }],
  ["/admin/traffic", { group: "overview", title: "Search & traffic", parent: "/admin" }],
  [HELP_HREF, { group: "overview", title: "User manual" }],
  ["/admin/user-manual/faq", { group: "overview", title: "FAQs", parent: HELP_HREF }],
  ["/admin/user-manual/settings-reference", { group: "overview", title: "Settings reference", parent: HELP_HREF }],

  // The Calendar (the content list) and its sub-pages, drawn under it (D-315).
  ["/admin/calendar", { group: "editorial", title: "Calendar" }],
  ["/admin/calendar/planner", { group: "editorial", title: "Planner", parent: "/admin/calendar" }],
  ["/admin/calendar/discovery", { group: "editorial", title: "Discovery", parent: "/admin/calendar" }],
  ["/admin/review", { group: "editorial", title: "Review", parent: "/admin/calendar" }],
  ["/admin/calendar/results", { group: "editorial", title: "Results", parent: "/admin/calendar" }],
  ["/admin/promotion", { group: "editorial", title: "Promotion", parent: "/admin/calendar" }],
  // Promotion's views, which were its Show drop-down (D-322).
  ...PROMOTION_VIEWS.map(([view, title]): [string, Place] => [promotionViewHref(view), { group: "editorial", title, parent: "/admin/promotion" }]),
  // Posts, Media and Editorial settings and their sub-pages, drawn under them (D-319); Posts' statuses, which were tabs
  // on the page, are sub-entries since D-322.
  ["/admin/posts", { group: "editorial", title: "Posts" }],
  ...POST_VIEWS.map(([status, title]): [string, Place] => [postsViewHref(status), { group: "editorial", title, parent: "/admin/posts" }]),
  ["/admin/posts/seo", { group: "editorial", title: "Bulk SEO", parent: "/admin/posts" }],
  ["/admin/pages", { group: "editorial", title: "Pages" }],
  [PAGES_TRASH_HREF, { group: "editorial", title: "Trash", parent: "/admin/pages" }],
  ["/admin/media", { group: "editorial", title: "Media" }],
  ["/admin/media/alt-text", { group: "editorial", title: "Alt text review", parent: "/admin/media" }],
  ["/admin/media/generate", { group: "editorial", title: "Generate", parent: "/admin/media" }],
  ["/admin/media/generate/history", { group: "editorial", title: "History", parent: "/admin/media" }],
  ...MEDIA_HISTORY_VIEWS.map(([kind, title]): [string, Place] => [mediaHistoryHref(kind), { group: "editorial", title, parent: "/admin/media/generate/history" }]),
  ["/admin/categories", { group: "editorial" }],
  ["/admin/tags", { group: "editorial" }],
  ["/admin/comments", { group: "editorial", title: "Comments" }],
  ...COMMENT_VIEWS.map(([status, title]): [string, Place] => [`/admin/comments?status=${status}`, { group: "editorial", title, parent: "/admin/comments" }]),
  ["/admin/messages", { group: "editorial" }],
  ...MESSAGE_VIEWS.map(([status, title]): [string, Place] => [`/admin/messages?status=${status}`, { group: "editorial", title, parent: "/admin/messages" }]),
  ["/admin/bookings", { group: "editorial" }],
  ...BOOKING_VIEWS.map(([status, title]): [string, Place] => [`/admin/bookings?status=${status}`, { group: "editorial", title, parent: "/admin/bookings" }]),
  [CALENDAR_SETTINGS_PATH, { group: "editorial", title: "Settings" }],
  [editorialSettingsPagePath("discovery"), { group: "editorial", title: "Discovery", parent: CALENDAR_SETTINGS_PATH }],
  [editorialSettingsPagePath("writing"), { group: "editorial", title: "Writing", parent: CALENDAR_SETTINGS_PATH }],
  [editorialSettingsPagePath("publishing"), { group: "editorial", title: "Publishing", parent: CALENDAR_SETTINGS_PATH }],
  // The Library's record pages (D-211), only while the SEO agent is set up (app/admin/layout.tsx).
  // Since D-322: shorter names, and the writing and image profiles as two entries.
  ["/admin/content/sources", { group: "editorial", title: "Sources", parent: CALENDAR_SETTINGS_PATH }],
  ["/admin/content/topics", { group: "editorial", title: "Categories", parent: CALENDAR_SETTINGS_PATH }],
  [profilesHref("writing"), { group: "editorial", title: "Writing profiles", parent: CALENDAR_SETTINGS_PATH }],
  [profilesHref("image"), { group: "editorial", title: "Image profiles", parent: CALENDAR_SETTINGS_PATH }],

  // Owned by the SEO agent module (lib/modules.ts): drawn only while it is set up.
  // Each entry's sub-pages are drawn under it (D-318).
  ["/admin/keywords", { group: "seo", title: "Keywords" }],
  ["/admin/keywords/tracked", { group: "seo", title: "Rank tracking", parent: "/admin/keywords" }],
  ["/admin/recommendations", { group: "seo", title: "Content opportunities" }],
  ["/admin/recommendations/gaps", { group: "seo", title: "Content gaps", parent: "/admin/recommendations" }],
  ["/admin/backlinks", { group: "seo" }],
  ["/admin/technical", { group: "seo", title: "Site audit" }],
  ["/admin/content-audit", { group: "seo", title: "Content audit", parent: "/admin/technical" }],
  ["/admin/page-insights", { group: "seo", title: "Page insights", parent: "/admin/technical" }],
  ["/admin/links", { group: "seo", title: "Internal links" }],
  ["/admin/links/broken", { group: "seo", title: "Broken links", parent: "/admin/links" }],
  ["/admin/links/keywords", { group: "seo", title: "Keyword links", parent: "/admin/links" }],
  ["/admin/links/suggestions", { group: "seo", title: "Link suggestions", parent: "/admin/links" }],
  ["/admin/ai-visibility", { group: "seo", title: "AI visibility" }],
  ["/admin/reports", { group: "seo", title: "Reports" }],
  ["/admin/search", { group: "seo", title: "Search performance", parent: "/admin/reports" }],
  ["/admin/analytics", { group: "seo", title: "Visitor analytics", parent: "/admin/reports" }],
  ["/admin/content/analytics", { group: "seo", title: "Content analytics", parent: "/admin/reports" }],
  ["/admin/redirects", { group: "seo" }],
  ["/admin/redirects/site-folder", { group: "seo", title: "Site folder rules", parent: "/admin/redirects" }],

  // The SEO agent's flows and crews, their runs, the models and data (also owned by the module), each with its
  // sub-pages drawn under it (D-317).
  ["/admin/crewai", { group: "ai", title: "Overview" }],
  ["/admin/crewai/config", { group: "ai", title: "Configuration", parent: "/admin/crewai" }],
  ["/admin/crewai/flows", { group: "ai", title: "Flows" }],
  ["/admin/crewai/workflows", { group: "ai", title: "Editorial workflows", parent: "/admin/crewai/flows" }],
  ["/admin/crewai/schedules", { group: "ai", title: "Schedules", parent: "/admin/crewai/flows" }],
  ["/admin/crewai/crews", { group: "ai", title: "Crews" }],
  ["/admin/crewai/categories", { group: "ai", title: "Categories", parent: "/admin/crewai/crews" }],
  ["/admin/crewai/agents", { group: "ai", title: "Agents" }],
  ["/admin/automation/skills", { group: "ai", title: "Skills" }],
  ["/admin/automation/skills/custom", { group: "ai", title: "Your skills", parent: "/admin/automation/skills" }],
  ["/admin/crewai/runs", { group: "ai", title: "Executions" }],
  [settingsCategoryHref("ai-seo"), { group: "ai", title: "AI settings" }],
  [settingsPartHref("ai-seo", "seo-rules"), { group: "ai", title: "SEO rules", parent: settingsCategoryHref("ai-seo") }],
  [settingsPartHref("ai-seo", "search-engines"), { group: "ai", title: "Search engines", parent: settingsCategoryHref("ai-seo") }],
  [settingsPartHref("ai-seo", "ml-retrieval"), { group: "ai", title: "ML & retrieval", parent: settingsCategoryHref("ai-seo") }],
  ["/admin/models", { group: "ai", title: "ML models", parent: settingsCategoryHref("ai-seo") }],
  ["/admin/article-index", { group: "ai", title: "Article index", parent: settingsCategoryHref("ai-seo") }],

  // Administration, each entry with its own pages drawn under it (D-316).
  ["/admin/appearance", { group: "admin", title: "Appearance" }],
  ["/admin/users", { group: "admin", title: "Users & access" }],
  ["/admin/profile", { group: "admin", title: "Profile", parent: "/admin/users" }],
  ["/admin/api-keys", { group: "admin", title: "API keys", parent: "/admin/users" }],
  ["/admin/privacy", { group: "admin", title: "Privacy", parent: "/admin/users" }],
  ["/admin/payments", { group: "admin", title: "Payments" }],
  ["/admin/invoices", { group: "admin", title: "Invoices", parent: "/admin/payments" }],
  ["/admin/backups", { group: "admin", title: "Backup & restore" }],
  ["/admin/export", { group: "admin", title: "Export & import", parent: "/admin/backups" }],
  ["/admin/system", { group: "admin", title: "System health" }],
  ["/admin/audit", { group: "admin", title: "Audit logs", parent: "/admin/system" }],
  ["/admin/cache", { group: "admin", title: "Cache", parent: "/admin/system" }],
  ["/admin/sync", { group: "admin", title: "Sync", parent: "/admin/system" }],
  ["/admin/database", { group: "admin", title: "Database", parent: "/admin/system" }],
  ["/admin/practice", { group: "admin", title: "Python practice" }],
  ["/admin/practice/problems", { group: "admin", title: "Problems", parent: "/admin/practice" }],
  ["/admin/practice/catalog", { group: "admin", title: "Roles & topics", parent: "/admin/practice" }],
  // /admin/settings opens General (D-169); the categories with entries of their own are drawn under it, every other
  // category is one choice away on that page.
  [settingsCategoryHref("general"), { group: "admin", title: "Settings" }],
  [settingsCategoryHref("integrations"), { group: "admin", title: "Integrations", parent: settingsCategoryHref("general") }],
  [settingsCategoryHref("email"), { group: "admin", title: "Notifications", parent: settingsCategoryHref("general") }],
  [settingsCategoryHref("security"), { group: "admin", title: "Security", parent: settingsCategoryHref("general") }],
];

/** A page as the menu shows it: `title` inside its group, `label` (its full name) where there is no group around it. */
/** `ancestors`: the entries it is drawn under, nearest first (at most two since D-322); `depth` is their number. */
export type MenuEntry = NavItem & { title: string; parent?: string; ancestors?: string[]; depth?: number };
export type MenuGroup = { id: string; label: string; icon: MenuIconName; items: MenuEntry[]; badge: number };
export type Menu = { groups: MenuGroup[] };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Put the pages a person may see into the groups. Empty groups are left out. */
export function arrangeMenu(items: NavItem[]): Menu {
  const order = new Map(MENU_PLACES.map(([href], i) => [href, i]));
  const place = new Map(MENU_PLACES);
  const byGroup = new Map<string, MenuEntry[]>();
  const extra = new Map<string, { label: string; items: MenuEntry[] }>();

  for (const item of items) {
    const p = place.get(item.href);
    if (p) {
      const list = byGroup.get(p.group) ?? [];
      list.push({ ...item, title: p.title ?? item.label, ...(p.parent ? { parent: p.parent } : {}) });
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
    // A sub-entry whose parent this person cannot see stands on its own.
    const seen = byGroup.get(def.id)?.map((i) => (i.parent && !items.some((x) => x.href === i.parent) ? { ...i, parent: undefined } : i));
    if (!seen || seen.length === 0) continue;
    // The chain of entries each one is drawn under (D-322: two levels at most).
    const parentOf = new Map(seen.map((i) => [i.href, i.parent]));
    const list = seen.map((i) => {
      const ancestors: string[] = [];
      for (let p = i.parent; p && ancestors.length < 2 && !ancestors.includes(p); p = parentOf.get(p)) ancestors.push(p);
      return ancestors.length ? { ...i, ancestors, depth: ancestors.length } : i;
    });
    list.sort((a, b) => (order.get(a.href) ?? 0) - (order.get(b.href) ?? 0));
    const label = def.alt && !list.some((i) => i.href === def.alt?.unless) ? def.alt.label : def.label;
    groups.push({ id: def.id, label, icon: def.icon, items: list, badge: total(list) });
  }
  // Pages without a place: after the known groups.
  for (const [id, g] of extra) groups.push({ id, label: g.label, icon: "more", items: g.items, badge: total(g.items) });
  return { groups };
}

// --- Which page is the current one ----------------------------------------------------------------------------------

type Query = { get(name: string): string | null } | null | undefined;

/**
 * How well a menu link fits the address: -1 when it does not. A link with a query fits only that exact page and query,
 * and then beats the plain link to the same page; otherwise the longest path wins, so /admin/keywords/tracked does not
 * also light up Keywords.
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
 * Pages that belong to another menu entry: while one is open, the menu marks its home as current. Every admin settings
 * category not in the menu (SETTINGS_IN_MENU) is Settings'. (The review queue and Promotion are Calendar sub-entries of
 * their own since D-315; Content sources, Topic categories and Writing & image profiles are Editorial settings'
 * sub-entries since D-319.)
 */
export const MENU_HOMES: [path: string, home: string][] = [
  // SEO intelligence and AI & automation pages that are views of one entry (D-312, lib/page-views.ts), or merged into one.
  // (Site audit's and Reports' other pages are its sub-entries since D-318.)
  ["/admin/crewai/reports", "/admin/reports"],
  ["/admin/settings", settingsCategoryHref("general")],
];

/** The menu entry that a page of another entry belongs to (MENU_HOMES), the longest matching path first. */
export function homeOf(pathname: string): { path: string; home: string } | undefined {
  let found: { path: string; home: string } | undefined;
  for (const [path, home] of MENU_HOMES) if ((pathname === path || pathname.startsWith(`${path}/`)) && path.length > (found?.path.length ?? 0)) found = { path, home };
  return found;
}

/**
 * The one current page among `items`, or undefined when the address is none of them (nor a page that belongs to one:
 * MENU_HOMES). A record page of the Library (Content sources, Topic categories, Writing & image profiles) whose entry
 * this person does not have marks Editorial settings.
 */
export function currentOf<T extends NavItem>(items: T[], pathname: string, query?: Query): T | undefined {
  let best: T | undefined;
  let bestFit = -1;
  for (const item of items) {
    const f = fit(item, pathname, query);
    if (f > bestFit) {
      best = item;
      bestFit = f;
    }
  }
  // A page with a home lights up its home, unless a menu link fits it better (a home under /admin/crewai beats the
  // console's Overview, which fits every /admin/crewai/ address).
  const homed = homeOf(pathname);
  if (homed && (!best || homed.path.length * 2 > bestFit)) {
    const home = items.find((i) => i.href === homed.home);
    if (home) return home;
  }
  if (best) return best;
  if (!libraryPageOf(pathname)) return undefined;
  return items.find((i) => i.href === CALENDAR_SETTINGS_PATH);
}

// --- Filter ---------------------------------------------------------------------------------------------------------

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

export type MenuMatch = { entry: MenuEntry; group: string };

/** Pages whose name, in-group name or group contains every word typed. */
export function filterMenu(menu: Menu, text: string): MenuMatch[] {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const out: MenuMatch[] = [];
  for (const g of menu.groups) {
    for (const entry of g.items) {
      const hay = fold(`${entry.label} ${entry.title} ${g.label}${entry.href === HELP_HREF ? " help" : ""}`);
      if (words.every((w) => hay.includes(w))) out.push({ entry, group: g.label });
    }
  }
  return out;
}

// --- What a person chose: the narrow menu, the open group and their pinned pages --------------------------------------

/** Kept in one small cookie (path /admin), so the server draws the menu as it was left: no jump after the page loads. */
export const NAV_PREFS_COOKIE = "admin_nav";
export const MAX_PINS = 8;
/**
 * `group`: the sidebar group a person left open, or null when they closed it; the group holding the current page
 * opens anyway. `subs`: the entries with sub-entries a person opened (true) or folded (false) (D-321); an entry they
 * never touched shows its sub-entries while it or one of them is the current page. (Cookies written before D-305 may
 * also hold `sections` and `open`: they are ignored.)
 */
export type NavPrefs = { rail: boolean; pins: string[]; group?: string | null; subs?: Record<string, boolean> };
/** At most this many remembered open or folded entries (the menu has fewer entries with sub-entries). */
export const MAX_SUB_CHOICES = 40;

const PIN = /^\/admin(\/[A-Za-z0-9_-]+)*(\?[A-Za-z0-9_=&-]+)?$/;
const GROUP_ID = /^[a-z][a-z0-9-]{0,40}$/;

/** Read the cookie's value. Anything unexpected (it is sent by the browser, so it can be anything) is dropped. */
export function readNavPrefs(value: string | null | undefined): NavPrefs {
  const none: NavPrefs = { rail: false, pins: [] };
  if (!value || value.length > 2000) return none;
  try {
    const v = JSON.parse(decodeURIComponent(value)) as { rail?: unknown; pins?: unknown; group?: unknown; subs?: unknown } | null;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return none;
    const pins = Array.isArray(v.pins) ? [...new Set(v.pins.filter((p): p is string => typeof p === "string" && p.length <= 100 && PIN.test(p)))].slice(0, MAX_PINS) : [];
    const group = v.group === null ? null : typeof v.group === "string" && GROUP_ID.test(v.group) ? v.group : undefined;
    const subs =
      typeof v.subs === "object" && v.subs !== null && !Array.isArray(v.subs)
        ? Object.fromEntries(Object.entries(v.subs).filter(([href, shown]) => typeof shown === "boolean" && href.length <= 100 && PIN.test(href) && !href.includes("?")).slice(0, MAX_SUB_CHOICES))
        : {};
    return { rail: v.rail === true, pins, ...(group !== undefined ? { group } : {}), ...(Object.keys(subs).length ? { subs: subs as Record<string, boolean> } : {}) };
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
      ...(prefs.group !== undefined ? { group: prefs.group } : {}),
      ...(prefs.subs && Object.keys(prefs.subs).length ? { subs: Object.fromEntries(Object.entries(prefs.subs).slice(-MAX_SUB_CHOICES)) } : {}),
    }),
  );

/**
 * Whether an entry's sub-entries are shown (D-321): always while one of them is the current page (the current page is
 * never hidden); otherwise as the person last left that entry, and when they never touched it, while the entry itself
 * is the current page.
 */
export function subsShown(parent: string, currentHref: string | undefined, currentParent: string | readonly string[] | undefined, subs: Record<string, boolean> | undefined): boolean {
  // `currentParent`: the current page's parent, or (D-322) every entry it is drawn under.
  if (Array.isArray(currentParent) ? currentParent.includes(parent) : currentParent === parent) return true;
  return subs?.[parent] ?? currentHref === parent;
}
