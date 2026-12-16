/**
 * Phase 14 (D-358): the SERP features of a tracked query beyond the AI Overview, and the editorial action each one
 * calls for. The features come from the rank checks the Live Google ranks job already buys (`item_types` on
 * seo_serp_ranks, stored since migration 0030); which of them link to this site is kept since migration 0106
 * (`owned_features`). No extra DataForSEO request is made. Pure: no database, no clock.
 */

/** Google's results-page features we name; any other type DataForSEO reports is kept in item_types and not shown. */
export const SERP_FEATURE_LABEL: Record<string, string> = {
  featured_snippet: "Featured snippet",
  people_also_ask: "People also ask",
  video: "Videos",
  short_videos: "Short videos",
  images: "Images",
  top_stories: "Top stories",
  discussions_and_forums: "Discussions and forums",
  knowledge_graph: "Knowledge panel",
  local_pack: "Local pack",
  answer_box: "Answer box",
  twitter: "X posts",
  related_searches: "Related searches",
};

/** The named features of one check, in a stable order (the AI Overview has its own badge and is left out). */
export function serpFeatures(itemTypes: readonly string[] | null | undefined): string[] {
  const have = new Set(itemTypes ?? []);
  return Object.keys(SERP_FEATURE_LABEL).filter((k) => have.has(k));
}

type Item = { type?: string; domain?: string | null; url?: string | null; items?: unknown };

const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");
const isOwn = (domain: string | null | undefined, host: string) => !!domain && (bare(domain) === bare(host) || bare(domain).endsWith(`.${bare(host)}`));

/**
 * The non-organic features whose result links to the site: the item's own domain, or (people also ask, videos, top
 * stories) one of its nested items' domains.
 */
export function ownedFeatures(items: readonly Item[] | null | undefined, host: string): string[] {
  const out = new Set<string>();
  for (const i of items ?? []) {
    if (!i?.type || i.type === "organic" || i.type === "paid" || !(i.type in SERP_FEATURE_LABEL)) continue;
    const nested = Array.isArray(i.items) ? (i.items as Item[]) : [];
    const nestedDomains = nested.flatMap((n) => [n?.domain, ...(Array.isArray((n as { expanded_element?: unknown })?.expanded_element) ? ((n as { expanded_element: Item[] }).expanded_element.map((e) => e?.domain)) : [])]);
    if (isOwn(i.domain, host) || nestedDomains.some((d) => isOwn(d, host))) out.add(i.type);
  }
  return serpFeatures([...out]);
}

export type SerpFeatureAction = { feature: string; action: "improve_article" | "review_intent"; reason: string };

/**
 * The editorial action each feature calls for, for a query the site ranks for (or tracks). Only features the site
 * does not already hold; a featured snippet only when the site is on page one (below that, ranking comes first).
 */
export function serpFeatureActions(check: { position: number | null; features: readonly string[]; owned: readonly string[] }): SerpFeatureAction[] {
  const owned = new Set(check.owned);
  const has = (f: string) => check.features.includes(f) && !owned.has(f);
  const out: SerpFeatureAction[] = [];
  if (has("featured_snippet") && check.position !== null && check.position <= 10)
    out.push({ feature: "featured_snippet", action: "improve_article", reason: `Another site holds the featured snippet and this site ranks ${check.position}: answer the query in about 50 words right under a heading that matches it.` });
  if (has("people_also_ask")) out.push({ feature: "people_also_ask", action: "improve_article", reason: "Google lists related questions: answer the ones the article covers in short sections, each under the question as its heading." });
  if (has("video") || has("short_videos")) out.push({ feature: has("video") ? "video" : "short_videos", action: "review_intent", reason: "The results show videos: readers may want to see it done; a short demo or recording could fit the article." });
  if (has("discussions_and_forums")) out.push({ feature: "discussions_and_forums", action: "review_intent", reason: "Forum threads rank here: readers want first-hand experience, so add what you ran, what failed and what you saw." });
  return out;
}
