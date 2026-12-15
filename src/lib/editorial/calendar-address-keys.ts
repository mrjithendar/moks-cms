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
