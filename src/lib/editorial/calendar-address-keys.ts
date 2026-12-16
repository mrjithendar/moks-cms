import type { ResultsQuery } from "@/lib/editorial/feedback";

/**
 * Query keys and #hashes the Calendar page reads (D-313); kept apart so the page's client helpers can import them.
 *
 * The Results section's own query keys on the Calendar page (D-313), so the list's filters (source, category, sort)
 * keep theirs.
 */
/** The Results section's topic coverage pager (Phase 14, D-359): its page number, 1-based. */
export const COVERAGE_PAGE_KEY = "tcpage";
export const RESULTS_KEYS = { period: "rperiod", source: "rsource", category: "rcategory", collection: "rcollection", metric: "rmetric", sort: "rsort", dir: "rdir" } as const satisfies Record<keyof ResultsQuery, string>;

/** Pipeline's old group anchors as the list's status filter. */
export const PIPELINE_GROUP_STATUS: Record<string, string> = {
  attention: "failed",
  progress: "in_progress",
  review: "awaiting_review",
  ready: "scheduled",
  scheduled: "scheduled",
  published: "published",
};

/**
 * The Discovery page's own keys: its one period (Latest 10, Today, This week…, or a custom range from / to), shared by
 * Discovery activity, the funnel and its Runs table; one selected run; "show all" for a long list; and, for the selected
 * run's candidate decisions (KAN-169), the decision shown and the page (server-side paging).
 */
export const DISCOVERY_KEYS = { period: "dperiod", from: "dfrom", to: "dto", run: "drun", all: "dall", decision: "ddec", page: "dpage" } as const;

/** Older Discovery keys (the funnel's days, Discovery activity's own period): the page moves them to DISCOVERY_KEYS. */
export const LEGACY_DISCOVERY_KEYS = ["ddays", "activity", "activityFrom", "activityTo", "activityAll"] as const;

/** The review section's own keys (D-314): which drafts it shows (was the queue's tabs) and its filters. */
export const REVIEW_KEYS = { show: "vshow", q: "vq", status: "vstatus", kind: "vkind", type: "vtype", priority: "vpriority", age: "vage", sort: "vsort" } as const;

/** The Promotion section's own keys (D-314): which list it shows (was the page's tabs) and its two sub-filters. */
export const PROMOTION_KEYS = { show: "pshow", status: "pstatus", ideas: "pideas" } as const;

/**
 * Promotion's views, in order, with their labels (the page's old tabs, then the menu's sub-items of 2026-12-15; since
 * Phase 03, D-342, the Promotion panel's Show drop-down). Each is `pshow=<view>` on the Calendar; none is Strategies.
 */
export const PROMOTION_VIEWS = [
  ["strategies", "Strategies"],
  ["drafts", "Posts to review"],
  ["opportunities", "Opportunities"],
  ["posted", "Posted"],
  ["ideas", "Content ideas"],
] as const;
export type PromotionView = (typeof PROMOTION_VIEWS)[number][0];

/** True for one of Promotion's views. */
export const isPromotionView = (v: string | null | undefined): v is PromotionView => PROMOTION_VIEWS.some(([s]) => s === v);

/** A Promotion view's address: the Calendar with the Promotion panel open on it (Phase 03, D-342). */
export const promotionViewHref = (view: PromotionView) => calendarSectionHref("promotion", {}, { [PROMOTION_KEYS.show]: view });

type RawQuery = Record<string, string | string[] | undefined>;
const firstOf = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The Calendar address's keys other than a section's own, so the section's links and forms keep the rest of the page. */
export function keepOf(raw: RawQuery, own: readonly string[]): Record<string, string> {
  const keep: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const one = firstOf(v);
    if (one && !own.includes(k)) keep[k] = one;
  }
  return keep;
}

/**
 * The Calendar's expandable panels (Phase 03, D-342): one Editorial → Calendar page holds the planner, the review queue,
 * Discovery activity, the performance summary (Results) and Promotion, each folded or open. Which are open is the
 * address's `panels` (a comma list; without it only the planner is open), and a panel is always open while the address
 * holds one of its own keys (a selected run, a review filter…), so every link into a section opens it.
 */
export const PANELS_KEY = "panels";
export const CALENDAR_PANELS = ["planner", "review", "discovery", "results", "promotion", "control"] as const;
export type CalendarPanel = (typeof CALENDAR_PANELS)[number];
/** Panels open when the address names none. */
export const DEFAULT_PANELS: readonly CalendarPanel[] = ["planner"];
/** Each panel's own query keys: one of them in the address opens the panel; closing the panel drops them. */
export const PANEL_KEYS: Record<CalendarPanel, readonly string[]> = {
  planner: ["week", "view"],
  review: Object.values(REVIEW_KEYS),
  discovery: Object.values(DISCOVERY_KEYS),
  results: [...Object.values(RESULTS_KEYS), COVERAGE_PAGE_KEY],
  promotion: Object.values(PROMOTION_KEYS),
  // KAN-162: the emergency control and the queue (no keys of its own: the queue's full list is the Runs page's).
  control: [],
};
/** Each panel's anchor on the page (the section's own id). */
export const PANEL_ANCHOR: Record<CalendarPanel, string> = { planner: "planner", review: "review-queue", discovery: "discovery-activity", results: "results", promotion: "promotion", control: "emergency-control" };

const isPanel = (v: string): v is CalendarPanel => (CALENDAR_PANELS as readonly string[]).includes(v);

/** The open panels of a Calendar address, in page order. */
export function openPanelsOf(raw: RawQuery): CalendarPanel[] {
  const named = firstOf(raw[PANELS_KEY]);
  const open = new Set<CalendarPanel>(named === undefined ? DEFAULT_PANELS : named.split(",").map((s) => s.trim()).filter(isPanel));
  for (const p of CALENDAR_PANELS) if (PANEL_KEYS[p].some((k) => firstOf(raw[k]))) open.add(p);
  return CALENDAR_PANELS.filter((p) => open.has(p));
}

/** The address's value for `panels` (empty when every panel is closed, so the default does not come back). */
export const panelsValue = (open: readonly CalendarPanel[]) => CALENDAR_PANELS.filter((p) => open.includes(p)).join(",");

/** Whether an open set is the default one (then the address needs no `panels`). */
const isDefaultSet = (open: readonly CalendarPanel[]) => panelsValue(open) === panelsValue(DEFAULT_PANELS);

/**
 * The address with the panels' open set written out, so a section's links and forms keep the other panels as they are.
 * The default set (the planner alone) is left out, so ordinary links stay short.
 */
export function withPanels(raw: RawQuery): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const one = firstOf(v);
    if (one !== undefined && k !== PANELS_KEY) out[k] = one;
  }
  const open = openPanelsOf(raw);
  if (!isDefaultSet(open)) out[PANELS_KEY] = panelsValue(open);
  return out;
}

/** The address that opens or closes one panel, keeping everything else; closing drops the panel's own keys. */
export function panelToggleHref(raw: RawQuery, panel: CalendarPanel, open: boolean): string {
  const now = openPanelsOf(raw);
  const next = open ? [...now, panel] : now.filter((p) => p !== panel);
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) {
    const one = firstOf(v);
    if (one && k !== PANELS_KEY && (open || !PANEL_KEYS[panel].includes(k))) q.set(k, one);
  }
  if (!isDefaultSet(next)) q.set(PANELS_KEY, panelsValue(next));
  const s = q.toString();
  return `/admin/calendar${s ? `?${s}` : ""}#${open ? PANEL_ANCHOR[panel] : `panel-${panel}`}`;
}

/** The panel a section's anchor belongs to (the anchors sections used when they were pages of their own, D-313–D-315). */
export const PANEL_OF_ANCHOR: Record<string, CalendarPanel> = {
  planner: "planner",
  discovery: "discovery",
  "discovery-activity": "discovery",
  run: "discovery",
  "review-queue": "review",
  promotion: "promotion",
  results: "results",
  "emergency-control": "control",
};

/**
 * A section's address on the Calendar page (Phase 03: the sections are panels of the one page again), with `keep`, the
 * section's own values (empty ones left out) and its panel open; the anchor brings the section into view.
 */
export function calendarSectionHref(hash: string, keep: Record<string, string>, own: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams(keep);
  for (const [k, v] of Object.entries(own)) if (v) q.set(k, v);
  const panel = PANEL_OF_ANCHOR[hash];
  if (panel) {
    const open = openPanelsOf(Object.fromEntries(q.entries()));
    const next = open.includes(panel) ? open : [...open, panel];
    if (isDefaultSet(next)) q.delete(PANELS_KEY);
    else q.set(PANELS_KEY, panelsValue(next));
  }
  const s = q.toString();
  return `/admin/calendar${s ? `?${s}` : ""}#${hash}`;
}

/**
 * Where an old Calendar sub-page's address goes (Phase 03: Plan, Discovery, Review, Results and Promotion were menu
 * sub-items, D-315): the Calendar with the whole query (a selected run, a review filter, an open row…) and the
 * section's panel open.
 */
export function calendarPanelAddress(raw: RawQuery, hash: string): string {
  return calendarSectionHref(hash, keepOf(raw, []), {});
}
