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

/** AI & automation → Workflows is the Editorial workflows section of AI & automation → Flows. */
export const workflowsAddress = (query: Query = {}) => keepQuery("/admin/crewai/flows", query, "#editorial-workflows");
