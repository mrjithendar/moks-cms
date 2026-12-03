/**
 * Sticky (pinned) posts (D-128). Pure, and free of server-only imports: the listing data layer, the save path, the
 * admin posts list and the editor all use it.
 *
 * - A post is pinned while `pinnedAt` is set and `pinnedUntil` is empty or still in the future. An end that has passed
 *   counts as not pinned at once (compared as UTC instants when a page renders); no job has to clear it.
 * - Pinned order: most recently pinned first (`pinnedAt` descending), then newest published, then slug.
 * - Listings (homepage lists, collection and category pages) put up to `max` pinned posts first and every other post
 *   after them in its usual date order. A pinned post past `max` stays in its date position. The result is a
 *   reordering of the same list, so paginating it never shows a post twice and every page boundary is fixed.
 * - Feeds, sitemaps, the news sitemap, llms.txt, search, related reading, tag and author pages keep date order: they
 *   read getPublishedContent() directly and never call pinnedFirst().
 */

type When = Date | string | null | undefined;

const time = (v: When): number => (v instanceof Date ? v.getTime() : typeof v === "string" && v ? Date.parse(v) : Number.NaN);

/** True while a pin is in force at `now`: pinned, and its end (if any) is still ahead. */
export function pinActive(pinnedAt: When, pinnedUntil: When, now: Date = new Date()): boolean {
  if (Number.isNaN(time(pinnedAt))) return false;
  const until = time(pinnedUntil);
  return Number.isNaN(until) || until > now.getTime();
}

/** What the listing data layer needs of an article: its pin (from the post row) and its date. */
type Pinnable = { slug: string; pin?: { at: string; until?: string }; pinned?: boolean; frontmatter: { publishedAt?: string } };

/**
 * Listing order (D-128): up to `max` pinned posts first, in pinned order, then the rest in the order given (newest
 * first). `max` null = every pinned post; 0 = none. Pinned posts moved to the top come back as copies marked
 * `pinned: true` (cards show the optional "Pinned" label only for them); nothing else is copied or changed.
 */
export function pinnedFirst<T extends Pinnable>(articles: T[], max: number | null, now: Date = new Date()): T[] {
  const limit = max === null ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(max));
  if (limit === 0) return articles;
  const top = articles
    .filter((a) => a.pin && pinActive(a.pin.at, a.pin.until, now))
    .sort((x, y) => time(y.pin!.at) - time(x.pin!.at) || time(y.frontmatter.publishedAt) - time(x.frontmatter.publishedAt) || x.slug.localeCompare(y.slug))
    .slice(0, limit);
  if (top.length === 0) return articles;
  const moved = new Set<T>(top);
  return [...top.map((a) => ({ ...a, pinned: true })), ...articles.filter((a) => !moved.has(a))];
}
