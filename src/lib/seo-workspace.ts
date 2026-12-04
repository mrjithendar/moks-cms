/**
 * Editorial calendar → SEO (D-168): one workspace for the keyword views and the content SEO tools, with a vertical
 * list beside them (components/editorial/SeoWorkspace.tsx) instead of the SEO tab's row of tabs and the Keywords page's
 * row of views under it. This file is that list, in order: the eight views of Keyword opportunities (`?view=`) and
 * Tracked keywords under "Keywords"; Recommendations, Content audit, Internal linking and Content analytics under
 * "Content". Every entry keeps its address.
 *
 * Pure (the keyword view type is a type import), so pages, navigation and tests share it.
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

export type SeoWorkspaceItemId = `view-${View}` | "tracked" | "recommendations" | "audit" | "links" | "analytics";
export type SeoWorkspaceItem = { id: SeoWorkspaceItemId; label: string; part: "keywords" | "content"; href: string };

export const SEO_WORKSPACE_PARTS = [
  { id: "keywords", label: "Keywords" },
  { id: "content", label: "Content" },
] as const;

/**
 * A view of Keyword opportunities. `filters` (the page's query) keeps the person's filters when they switch views, as
 * the view tabs did; the page, the sort and the view itself start over.
 */
export function keywordViewHref(view: View, filters?: string | URLSearchParams): string {
  const q = new URLSearchParams(filters ?? "");
  for (const k of ["view", "offset", "sort"]) q.delete(k);
  if (view !== "all") q.set("view", view);
  const s = q.toString();
  return `/admin/keywords${s ? `?${s}` : ""}`;
}

/** The workspace's entries; `filters` as for keywordViewHref (only the Keywords page passes them). */
export function seoWorkspaceItems(filters?: string | URLSearchParams): SeoWorkspaceItem[] {
  return [
    ...KEYWORD_VIEWS.map((v): SeoWorkspaceItem => ({ id: `view-${v.id}`, label: v.label, part: "keywords", href: keywordViewHref(v.id, filters) })),
    { id: "tracked", label: "Tracked keywords", part: "keywords", href: "/admin/keywords/tracked" },
    { id: "recommendations", label: "Recommendations", part: "content", href: "/admin/recommendations" },
    { id: "audit", label: "Content audit", part: "content", href: "/admin/content-audit" },
    { id: "links", label: "Internal linking", part: "content", href: "/admin/links" },
    { id: "analytics", label: "Content analytics", part: "content", href: "/admin/content/analytics" },
  ];
}
