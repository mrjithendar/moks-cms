/**
 * Old addresses of SEO intelligence and AI & automation pages that were merged into another page (D-312, redesign
 * phase 8): each opens its new home with the same query string, so bookmarks, pinned menu entries and links in mail
 * keep their filters. Pure, so the redirect pages and the tests share it.
 */

type Query = Record<string, string | string[] | undefined>;

/** `path` with every value of `query` kept, then `hash`. */
export function keepQuery(path: string, query: Query, hash = ""): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) params.append(k, one);
  }
  const q = params.toString();
  return `${path}${q ? `?${q}` : ""}${hash}`;
}

/** AI & automation → CrewAI reports became SEO intelligence → Reports, which has the same filters (q, category, status, type, from, to, page). */
export const crewaiReportsAddress = (query: Query = {}) => keepQuery("/admin/reports", query);

/**
 * AI & automation → Flows → Editorial workflows: a page of its own again since D-317 (D-312 had made it a section of
 * Flows, `/admin/crewai/flows#editorial-workflows`). A fragment never reaches the server, so the Flows page sends that
 * old anchor here in the browser (OldWorkflowsAnchor), with the query kept.
 */
export const WORKFLOWS_PATH = "/admin/crewai/workflows";
export const OLD_WORKFLOWS_ANCHOR = "#editorial-workflows";

/** Where an address of the Flows page goes: the Editorial workflows page for the old anchor (query kept), else null. */
export function oldWorkflowsAnchorTarget(hash: string, search: string): string | null {
  if (hash !== OLD_WORKFLOWS_ANCHOR) return null;
  const q = new URLSearchParams(search).toString();
  return `${WORKFLOWS_PATH}${q ? `?${q}` : ""}`;
}

/**
 * SEO intelligence → Reports → Search performance folded into Overview → Search & traffic (D-334): its device and
 * country split and its gaining and losing pages are sections there, its query views are Keywords' views. The old
 * address redirects permanently, the period (range, start, end, searchType…) kept.
 */
export const SEARCH_PERFORMANCE_PATH = "/admin/search";
export const searchPerformanceAddress = (query: Query = {}) => keepQuery("/admin/traffic", query);

/** SEO intelligence → Reports → Visitor analytics folded into Search & traffic's Visitors section (D-341), filters kept. */
export const VISITOR_ANALYTICS_PATH = "/admin/analytics";
export const visitorAnalyticsAddress = (query: Query = {}) => keepQuery("/admin/traffic", query, "#visitors");
