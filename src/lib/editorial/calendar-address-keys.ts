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

/** The Discovery funnel's own keys on the Calendar page (D-314): the period in days and one run. */
export const DISCOVERY_KEYS = { days: "ddays", run: "drun" } as const;

/** The review section's own keys (D-314): which drafts it shows (was the queue's tabs) and its filters. */
export const REVIEW_KEYS = { show: "vshow", q: "vq", status: "vstatus", kind: "vkind", type: "vtype", priority: "vpriority", age: "vage", sort: "vsort" } as const;

/** The Promotion section's own keys (D-314): which list it shows (was the page's tabs) and its two sub-filters. */
export const PROMOTION_KEYS = { show: "pshow", status: "pstatus", ideas: "pideas" } as const;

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

/** A Calendar address with `keep` and a section's own values (empty ones left out), ending at the section's anchor. */
export function calendarSectionHref(hash: string, keep: Record<string, string>, own: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams(keep);
  for (const [k, v] of Object.entries(own)) if (v) q.set(k, v);
  const s = q.toString();
  return `/admin/calendar${s ? `?${s}` : ""}#${hash}`;
}
