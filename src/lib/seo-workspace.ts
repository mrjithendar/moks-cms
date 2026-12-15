/**
 * The views of the keyword report (/admin/keywords?view=): their names, what each shows, and their addresses. Which
 * are views of Keywords is in lib/page-views.ts (D-312), which replaced the SEO workspace's side list of D-168; content
 * gaps is a page of its own, Content opportunities → Content gaps (D-318).
 *
 * Pure (the keyword view type is a type import), so pages and tests share it.
 */

import type { View } from "./seo-intel/keywords";

/** The views of Keyword opportunities, in order, with what each shows (shown above its table). */
export const KEYWORD_VIEWS: readonly { id: View; label: string; description: string }[] = [
  { id: "all", label: "All queries", description: "Every query with impressions in the period." },
  { id: "striking", label: "Striking distance", description: "Positions 4–20, sorted by click gap: a modest improvement moves them onto page one or up it." },
  { id: "low_ctr", label: "Low CTR", description: "Position ≤ 5 but CTR far below your site's curve: a title/meta job." },
  { id: "rising", label: "Rising", description: "Impressions grew strongly against the previous period." },
  { id: "new", label: "New", description: "Queries first seen in this period." },
  { id: "lost", label: "Lost / declining", description: "Gone from results, or fell several positions." },
  { id: "cannibalization", label: "Cannibalization", description: "One query, two or more of your pages getting impressions. Fix by consolidating, differentiating or linking — never by deleting." },
  { id: "gaps", label: "Content gaps", description: "Query clusters with demand but no page that ranks well (best position > 15)." },
];

/** Content opportunities → Content gaps (D-318): the keyword report's content gaps view, as a page of its own. */
export const CONTENT_GAPS_PATH = "/admin/recommendations/gaps";

/**
 * A view of Keyword opportunities. `filters` (the page's query) keeps the person's filters when they switch views, as
 * the view tabs did; the page, the sort and the view itself start over. Content gaps opens its own page.
 */
export function keywordViewHref(view: View, filters?: string | URLSearchParams): string {
  const q = new URLSearchParams(filters ?? "");
  for (const k of ["view", "offset", "sort"]) q.delete(k);
  if (view !== "all" && view !== "gaps") q.set("view", view);
  const s = q.toString();
  return `${view === "gaps" ? CONTENT_GAPS_PATH : "/admin/keywords"}${s ? `?${s}` : ""}`;
}

/**
 * The old address of content gaps, /admin/keywords?view=gaps (D-312), opens Content gaps with every other key of
 * `query` kept (D-318).
 */
export function contentGapsAddress(query: Record<string, string | string[] | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (k === "view" || v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) q.append(k, one);
  }
  const s = q.toString();
  return `${CONTENT_GAPS_PATH}${s ? `?${s}` : ""}`;
}
