import { collectionLabels, collections, type CategoryInfo, type Collection } from "@/config/taxonomy";
import { getCategories } from "@/lib/categories";
import { sitemapEntries, type SitemapEntry } from "./sitemap";

/** A link on the readers' sitemap. */
export type SitemapLink = { path: string; title: string; date?: string };

/** One section of the site (Articles, News, Projects): its listing page and its articles by category. */
export type SitemapSection = {
  collection: Collection;
  label: string;
  /** The section's listing page, when it is listed. */
  path: string | null;
  /** Its articles, newest first, under their category (in the categories' order). */
  groups: { category: string; label: string; path: string | null; articles: SitemapLink[] }[];
};

/** The readers' sitemap at /sitemap: the entries of sitemap.xml (sitemapEntries), grouped for people. */
export type HtmlSitemap = {
  /** Home, the pages from Admin → Pages and Hire me. */
  pages: SitemapLink[];
  sections: SitemapSection[];
  /** Category pages that are indexable. */
  topics: SitemapLink[];
  authors: SitemapLink[];
  /** The public user manual: its home page and one page per guide. */
  manual: SitemapLink[];
};

const link = (e: SitemapEntry): SitemapLink => ({ path: e.path, title: e.title, ...(e.publishedAt ? { date: e.publishedAt } : {}) });

/**
 * Pure: group the sitemap entries for the page. Every entry is shown exactly where its kind belongs and nothing else
 * is added, so the page links to the same URLs as sitemap.xml (apart from the page itself, which does not link to
 * itself). Categories without a category entry (thin or without an intro) are plain headings.
 */
export function groupSitemap(entries: SitemapEntry[], categories: CategoryInfo[]): HtmlSitemap {
  const of = (kind: SitemapEntry["kind"]) => entries.filter((e) => e.kind === kind);
  const categoryPages = new Map(of("category").map((e) => [e.category!, e.path]));
  const order = new Map(categories.map((c, i) => [c.slug, i]));
  const labels = new Map(categories.map((c) => [c.slug, c.label]));
  const articles = of("article");

  const sections: SitemapSection[] = [];
  for (const collection of collections) {
    const listing = of("collection").find((e) => e.collection === collection);
    const items = articles.filter((a) => a.collection === collection);
    if (!listing && items.length === 0) continue;
    const byCategory = new Map<string, SitemapLink[]>();
    for (const a of items) byCategory.set(a.category!, [...(byCategory.get(a.category!) ?? []), link(a)]);
    const groups = [...byCategory.entries()]
      // Known categories in their order, then any category no longer in the list (by slug).
      .sort(([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b))
      .map(([category, list]) => ({ category, label: labels.get(category) ?? category, path: categoryPages.get(category) ?? null, articles: list }));
    sections.push({ collection, label: listing?.title ?? collectionLabels[collection], path: listing?.path ?? null, groups });
  }

  const byTitle = (a: SitemapLink, b: SitemapLink) => a.title.localeCompare(b.title);
  return {
    pages: [...of("home").map(link), ...of("page").map(link).sort(byTitle), ...of("hire-me").map(link)],
    sections,
    topics: of("category").map(link),
    authors: of("author").map(link).sort(byTitle),
    manual: of("guide").map(link),
  };
}

/** The readers' sitemap, from the same entries as sitemap.xml. */
export async function htmlSitemap(now: Date = new Date()): Promise<HtmlSitemap> {
  return groupSitemap(await sitemapEntries(now), await getCategories());
}

/** Every path the readers' sitemap links to, once each (tests compare it with sitemap.xml). */
export function htmlSitemapPaths(map: HtmlSitemap): string[] {
  const paths = [
    ...map.pages,
    ...map.topics,
    ...map.authors,
    ...map.manual,
    ...map.sections.flatMap((s) => [...(s.path ? [{ path: s.path }] : []), ...s.groups.flatMap((g) => [...(g.path ? [{ path: g.path }] : []), ...g.articles])]),
  ].map((l) => l.path);
  return [...new Set(paths)];
}
