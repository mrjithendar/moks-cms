/**
 * The suggested editorial action for one published Calendar article (D-351, Phase 14), read from its measured
 * windows. Pure and deterministic: no model, no network, no writes. A suggestion is only made once the article has
 * enough Search Console data to say something (the MIN_* constants), so a handful of impressions never turns into an
 * action, and nothing here changes the site or the plan: the editor decides (approval stays human).
 *
 * The rules, in order (the first that applies wins):
 * 1. consolidate: the article shares at least MIN_SHARED_QUERIES Search Console queries with another article.
 * 2. refresh: days 29–56 kept less than (1 − DECAY_DROP) of the daily clicks of days 1–28 (blog articles only; news is
 *    expected to fade).
 * 3. review_intent (snippet): ranks on page one but its CTR is under half of what that position usually gets.
 * 4. improve_article: ranks 8–20 (striking distance) on enough impressions.
 * 5. add_internal_links: shows on enough impressions but ranks beyond 20.
 * 6. review_intent (no demand): 28 days in, hardly any impressions at all.
 */
import { expectedCtr } from "@/lib/seo-intel/queries";
import type { OutcomeRow, OutcomeWindow } from "./feedback";

export const OUTCOME_ACTIONS = ["consolidate", "refresh", "review_intent", "improve_article", "add_internal_links"] as const;
export type OutcomeActionKind = (typeof OUTCOME_ACTIONS)[number];
export type OutcomeAction = { action: OutcomeActionKind; label: string; reason: string };

/** Minimum samples before any suggestion (Phase 14: learning must not run on noise). */
export const MIN_IMPRESSIONS = 100;
export const MIN_CLICKS_FOR_DECAY = 20;
export const DECAY_DROP = 0.3;
export const MIN_SNIPPET_IMPRESSIONS = 200;
export const LOW_DEMAND_IMPRESSIONS = 50;
export const MIN_SHARED_QUERIES = 3;

export const ACTION_LABELS: Record<OutcomeActionKind, string> = {
  consolidate: "Consolidate",
  refresh: "Refresh",
  review_intent: "Review intent",
  improve_article: "Improve article",
  add_internal_links: "Add internal links",
};

/** Queries an article shares with another article in the last 90 synced days (see `articleOverlaps`). */
export type Overlap = { sharedQueries: number; otherTitle: string | null };

const pct = (v: number) => `${Math.round(v * 100)}%`;
const pos = (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: 1 });

/** The window to judge on: the latest full one measured (90, else 28 days). */
function latestOverall(r: Pick<OutcomeRow, "d28" | "d90">): OutcomeWindow | null {
  return r.d90 ?? r.d28 ?? null;
}

export function suggestOutcomeAction(r: Pick<OutcomeRow, "collection" | "d28" | "d56" | "d90">, overlap?: Overlap | null): OutcomeAction | null {
  const make = (action: OutcomeActionKind, reason: string): OutcomeAction => ({ action, label: ACTION_LABELS[action], reason });
  if (!r.d28) return null;
  if (overlap && overlap.sharedQueries >= MIN_SHARED_QUERIES)
    return make("consolidate", `Shares ${overlap.sharedQueries} search queries with ${overlap.otherTitle ? `“${overlap.otherTitle}”` : "another article"}; merging or differentiating them stops the two competing.`);
  if (r.collection !== "news" && r.d56 && r.d28.clicks >= MIN_CLICKS_FOR_DECAY) {
    // d28 covers 28 days, d56 the next 28 (days 29–56): equal lengths, so totals compare directly.
    const kept = r.d56.clicks / r.d28.clicks;
    if (kept <= 1 - DECAY_DROP) return make("refresh", `Clicks fell from ${r.d28.clicks} in the first 28 days to ${r.d56.clicks} in days 29–56 (${pct(1 - kept)} lower).`);
  }
  const w = latestOverall(r)!;
  if (w.position !== null && w.impressions >= MIN_SNIPPET_IMPRESSIONS && w.position <= 10 && w.ctr !== null && w.ctr < expectedCtr(w.position) / 2)
    return make("review_intent", `Average position ${pos(w.position)} but a CTR of ${pct(w.ctr)}, under half of what that position usually gets: the title and description may not match what searchers want.`);
  if (w.position !== null && w.impressions >= MIN_IMPRESSIONS && w.position > 8 && w.position <= 20)
    return make("improve_article", `Average position ${pos(w.position)} on ${w.impressions} impressions: close to the top results, so a deeper article could move it up.`);
  if (w.position !== null && w.impressions >= MIN_IMPRESSIONS && w.position > 20)
    return make("add_internal_links", `${w.impressions} impressions but an average position of ${pos(w.position)}: links from related articles help it rank.`);
  if (r.d28.impressions < LOW_DEMAND_IMPRESSIONS)
    return make("review_intent", `Only ${r.d28.impressions} impressions in its first 28 days: check the topic has search demand and the article answers it.`);
  return null;
}

/** Where the editor acts on a suggestion (all existing admin pages; no new flow). The Calendar item links here (D-370). */
export function actionHref(a: OutcomeActionKind, postId: string | null): string | null {
  if (a === "consolidate") return "/admin/keywords?view=cannibalization";
  if (a === "add_internal_links") return "/admin/links/suggestions";
  return postId ? `/admin/posts/${postId}` : null;
}

/** What the place `actionHref` opens is called, for the link's words. */
export function actionPlace(a: OutcomeActionKind): string {
  if (a === "consolidate") return "Open the overlapping queries";
  if (a === "add_internal_links") return "Open link suggestions";
  return "Open in the editor";
}

/**
 * Where a report's suggestion takes the editor first: the article's Calendar item, which shows the measured windows,
 * the suggestion and its reason, and links on to where to act (D-370: reports and actions stay in the Calendar).
 */
export const calendarItemHref = (calendarId: string) => `/admin/calendar?open=c:${encodeURIComponent(calendarId)}`;
