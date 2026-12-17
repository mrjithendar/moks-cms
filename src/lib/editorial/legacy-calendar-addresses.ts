import { calendarSectionHref, DISCOVERY_KEYS, isPromotionView, keepOf, LEGACY_DISCOVERY_KEYS, PROMOTION_KEYS, RESULTS_KEYS, REVIEW_KEYS } from "@/lib/editorial/calendar-address-keys";
import { legacyDiscoveryPeriod } from "@/lib/editorial/discovery-activity-policy";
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
  invalid: { status: "invalid", validation: "invalid" },
  scheduled: { status: "scheduled" },
  review: { status: "awaiting_review" },
  checks_failed: { status: "failed" },
  published: { status: "published" },
  held: { status: "invalid", validation: "held" },
  failed: { status: "invalid", validation: "failed" },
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

/**
 * /admin/calendar/results?… with Results' old keys → the Calendar's performance summary (Results) with its own keys
 * (D-313, Phase 03), same filters, metric and sort.
 */
export function resultsAddress(raw: Raw): string {
  const own: Record<string, string | null> = {};
  for (const [k, key] of Object.entries(RESULTS_KEYS)) {
    const v = first(raw[k]) || first(raw[key]);
    own[key] = v ? v.slice(0, 60) : null;
  }
  return calendarSectionHref("results", {}, own);
}

/**
 * Topic discovery's older addresses (D-314, and the Discovery page before its one period): the funnel's days (`days`,
 * `ddays`) and Discovery activity's period (`activity`, `activityFrom`, `activityTo`) become the page's one period, the
 * nearest choice (24 hours → Today, 7 days → This week, 30 days → This month, a custom range as it was); a run (`run`,
 * `drun`) and "show all" carry over. Keys already in the new form are kept.
 */
export function discoveryAddress(raw: Raw): string {
  const old = legacyDiscoveryPeriod({ activity: first(raw.activity), activityFrom: first(raw.activityFrom), activityTo: first(raw.activityTo), days: first(raw.ddays) || first(raw.days) });
  const current = first(raw[DISCOVERY_KEYS.period]);
  const run = first(raw[DISCOVERY_KEYS.run]) || first(raw.run);
  // The address's other keys (the list's filters, an open row, the open panels) stay as they were.
  const keep = keepOf(raw, [...LEGACY_DISCOVERY_KEYS, "days", "run", ...Object.values(DISCOVERY_KEYS)]);
  return calendarSectionHref(run ? "run" : "discovery-activity", keep, {
    [DISCOVERY_KEYS.period]: current || old?.period || null,
    [DISCOVERY_KEYS.from]: current ? first(raw[DISCOVERY_KEYS.from]) || null : (old?.from ?? null),
    [DISCOVERY_KEYS.to]: current ? first(raw[DISCOVERY_KEYS.to]) || null : (old?.to ?? null),
    [DISCOVERY_KEYS.run]: run ? run.slice(0, 100) : null,
    [DISCOVERY_KEYS.all]: first(raw[DISCOVERY_KEYS.all]) || first(raw.activityAll) ? "1" : null,
  });
}

/** The review queue (D-314): its tab becomes the Review section's Show filter, and its filters that section's keys. */
export function reviewAddress(raw: Raw): string {
  const tab = first(raw.tab);
  const own: Record<string, string | null> = { [REVIEW_KEYS.show]: tab === "news" || tab === "unreviewed" || tab === "done" ? tab : "articles" };
  for (const k of ["q", "status", "kind", "type", "priority", "age", "sort"] as const) own[REVIEW_KEYS[k]] = first(raw[k]) || null;
  return calendarSectionHref("review-queue", {}, own);
}

/**
 * Promotion (D-314): its old tab becomes the view (`pshow`, a view of the Calendar's Promotion panel since Phase 03). (Its old Settings tab is
 * handled by the page.) `show` was the Content ideas sub-filter (dismissed, sent); a `show` naming a view
 * (`?show=drafts`) opens that view, and a `pshow` already in the address is kept when no tab names one.
 */
export function promotionAddress(raw: Raw): string {
  const tab = first(raw.tab);
  const show = [tab, first(raw.show), first(raw[PROMOTION_KEYS.show])].find(isPromotionView) ?? "strategies";
  const status = first(raw.status) === "dismissed" ? "dismissed" : null;
  const ideas = first(raw.show) === "dismissed" || first(raw.show) === "sent" ? first(raw.show) : null;
  return calendarSectionHref("promotion", {}, { [PROMOTION_KEYS.show]: show, [PROMOTION_KEYS.status]: status, [PROMOTION_KEYS.ideas]: ideas });
}

/** One item's quality report (D-314): its Calendar row, opened, where the report is now part of the row's details. */
export const qualityAddress = (id: string) => `${CALENDAR}?open=c:${id}#row-c-${id}`;
