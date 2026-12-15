import type { ResultsQuery } from "@/lib/editorial/feedback";

/**
 * Query keys and #hashes the Calendar page reads (D-313); kept apart so the page's client helpers can import them.
 *
 * The Results section's own query keys on the Calendar page (D-313), so the list's filters (source, category, sort)
 * keep theirs.
 */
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
 * Discovery activity, the funnel and its Runs table; one selected run; and "show all" for a long list.
 */
export const DISCOVERY_KEYS = { period: "dperiod", from: "dfrom", to: "dto", run: "drun", all: "dall" } as const;

/** Older Discovery keys (the funnel's days, Discovery activity's own period): the page moves them to DISCOVERY_KEYS. */
export const LEGACY_DISCOVERY_KEYS = ["ddays", "activity", "activityFrom", "activityTo", "activityAll"] as const;

/** The review section's own keys (D-314): which drafts it shows (was the queue's tabs) and its filters. */
export const REVIEW_KEYS = { show: "vshow", q: "vq", status: "vstatus", kind: "vkind", type: "vtype", priority: "vpriority", age: "vage", sort: "vsort" } as const;

/** The Promotion section's own keys (D-314): which list it shows (was the page's tabs) and its two sub-filters. */
export const PROMOTION_KEYS = { show: "pshow", status: "pstatus", ideas: "pideas" } as const;

/**
 * Promotion's views, in menu order, with their labels (the page's old tabs, then its Show drop-down; since 2026-12-15
 * the menu's sub-items under Promotion). Each is `/admin/promotion?pshow=<view>`; a plain `/admin/promotion` is the
 * first, Strategies.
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

/** A Promotion view's own address (the menu's sub-item). */
export const promotionViewHref = (view: PromotionView) => `/admin/promotion?${PROMOTION_KEYS.show}=${view}`;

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
 * The Calendar's own pages (D-315: the menu's Calendar sub-items), by the anchor a section used when it was part of the
 * one Calendar page (D-313, D-314). Each section is now a page of its own.
 */
export const CALENDAR_SECTION_PAGES: Record<string, string> = {
  discovery: "/admin/calendar/discovery",
  run: "/admin/calendar/discovery",
  "review-queue": "/admin/review",
  promotion: "/admin/promotion",
  results: "/admin/calendar/results",
};

/** A section's page with `keep` and the section's own values (empty ones left out); `#run` stays as an anchor. */
export function calendarSectionHref(hash: string, keep: Record<string, string>, own: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams(keep);
  for (const [k, v] of Object.entries(own)) if (v) q.set(k, v);
  const s = q.toString();
  return `${CALENDAR_SECTION_PAGES[hash] ?? "/admin/calendar"}${s ? `?${s}` : ""}${hash === "run" || !CALENDAR_SECTION_PAGES[hash] ? `#${hash}` : ""}`;
}

/**
 * Where a Calendar address with a section's own keys goes now (old links, D-313/D-314): that section's page (D-315) with
 * only the section's keys, so the list's filters (status, source…) are not read as the section's. Null for a plain
 * Calendar address.
 */
export function sectionPageOf(raw: RawQuery): string | null {
  const pick = (keys: readonly string[]) => {
    const q = new URLSearchParams();
    for (const k of keys) {
      const v = firstOf(raw[k]);
      if (v) q.set(k, v.slice(0, 200));
    }
    return q;
  };
  const go = (page: string, q: URLSearchParams, hash = "") => (q.toString() ? `${page}?${q.toString()}${hash}` : null);
  return (
    go(CALENDAR_SECTION_PAGES.results!, pick(Object.values(RESULTS_KEYS))) ??
    go(CALENDAR_SECTION_PAGES.discovery!, pick([...LEGACY_DISCOVERY_KEYS, ...Object.values(DISCOVERY_KEYS)]), firstOf(raw[DISCOVERY_KEYS.run]) ? "#run" : "") ??
    go(CALENDAR_SECTION_PAGES["review-queue"]!, pick(Object.values(REVIEW_KEYS))) ??
    go(CALENDAR_SECTION_PAGES.promotion!, pick(Object.values(PROMOTION_KEYS)))
  );
}
