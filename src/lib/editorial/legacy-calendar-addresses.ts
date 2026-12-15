import { RESULTS_KEYS } from "@/lib/editorial/calendar-address-keys";
import { topicFilter, type TopicFilterId } from "@/lib/editorial/topic-lifecycle";

/**
 * Where the old Calendar views' addresses go now that Topics, Pipeline and Results are part of Editorial → Calendar
 * (D-313). Each keeps what its query string meant: a Topics filter becomes the list's matching status (and validation)
 * filter, Results' keys become the Results section's own keys, and Pipeline's groups (only in the address's #hash)
 * are read by the page itself (components/editorial/workspace/PageHelpers.tsx, LegacyItemHash).
 */
type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const CALENDAR = "/admin/calendar";

/** A Topics status filter as the list's status (and validation) filter. */
const TOPIC_STATUS: Record<TopicFilterId, { status: string; validation?: string }> = {
  all: { status: "all" },
  not_validated: { status: "new", validation: "new" },
  valid: { status: "validated" },
  invalid: { status: "closed", validation: "invalid" },
  scheduled: { status: "scheduled" },
  review: { status: "awaiting_review" },
  checks_failed: { status: "failed" },
  published: { status: "published" },
  held: { status: "new", validation: "held" },
  failed: { status: "failed", validation: "failed" },
  rejected: { status: "closed" },
  routed: { status: "closed" },
  expired: { status: "closed" },
  archived: { status: "closed" },
  trash: { status: "trashed" },
};
/** Topics' sorts as the list's (it has no "last seen": the nearest is last updated). */
const TOPIC_SORT: Record<string, string> = { seen: "updated", newest: "newest", score: "score", publish: "scheduled" };

function address(q: URLSearchParams, hash = "") {
  const s = q.toString();
  return `${CALENDAR}${s ? `?${s}` : ""}${hash}`;
}

/**
 * /admin/calendar/topics?… → the list with the same filter. Search, source and category carry over; Topics' first-seen
 * dates do not (the list's dates are publication dates), nor does its page number (the list pages differently).
 */
export function topicsAddress(raw: Raw): string {
  const q = new URLSearchParams();
  const f = TOPIC_STATUS[topicFilter(first(raw.status))];
  q.set("status", f.status);
  if (f.validation) q.set("validation", f.validation);
  for (const k of ["q", "source", "category"] as const) {
    const v = first(raw[k]).trim();
    if (v) q.set(k, v.slice(0, 100));
  }
  const sort = TOPIC_SORT[first(raw.sort)];
  if (sort && sort !== "updated") q.set("sort", sort);
  return address(q);
}

/** /admin/calendar/pipeline → the Calendar (its old #group hash is kept by the browser and read by the page). */
export const pipelineAddress = () => CALENDAR;

/** /admin/calendar/results?… → the Calendar's Results section, open, with the same filters, metric and sort. */
export function resultsAddress(raw: Raw): string {
  const q = new URLSearchParams();
  for (const [k, key] of Object.entries(RESULTS_KEYS)) {
    const v = first(raw[k]);
    if (v) q.set(key, v.slice(0, 60));
  }
  // Open the section even with no filter: `rperiod=all` is the default period, so it changes nothing else.
  if (![...q.keys()].length) q.set(RESULTS_KEYS.period, "all");
  return address(q, "#results");
}
