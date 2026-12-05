import type { MetadataRoute } from "next";
import { isRedirectedOrGone } from "@/config/redirects";
import { absoluteUrl } from "@/config/site";
import { collectionLabels, collections, type Collection } from "@/config/taxonomy";
import { getCategories } from "@/lib/categories";
import { articlesInCategory, getAuthors, getPages, getPublishedContent, isCategoryIndexable, lastModified, type Article, type Page } from "@/lib/content";
import { getPublishedConfig } from "@/lib/site-config/store";
import { GUIDE, GUIDE_PUBLIC_BASE, guideArticlePath } from "@/lib/user-guide";
import { isSelfCanonical } from "./canonical";

/** The readers' sitemap (src/app/sitemap/page.tsx). /sitemap.xml is Next's metadata route (src/app/sitemap.ts). */
export const HTML_SITEMAP_PATH = "/sitemap";

/**
 * One canonical, indexable URL of the site. /sitemap.xml and the readers' sitemap at /sitemap are both made from the
 * same list (sitemapEntries), so they can never disagree: the XML uses `path` and `lastModified`, the HTML page also
 * the title and, for an article, its collection and category to group it.
 */
export type SitemapEntry = {
  kind: "home" | "collection" | "category" | "author" | "page" | "hire-me" | "guide" | "html-sitemap" | "article";
  /** Site path ("/blog/my-post"); absoluteUrl() makes the XML <loc>. */
  path: string;
  /** What the readers' sitemap shows for the link. */
  title: string;
  lastModified?: string;
  /** Article: the public cover image it shows (an image sitemap entry). */
  image?: string;
  /** Collection listing and article. */
  collection?: Collection;
  /** Category page (its slug) and article (its category). */
  category?: string;
  /** Article. */
  publishedAt?: string;
};

function newest(articles: Article[]): string | undefined {
  return articles.map(lastModified).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

/**
 * Whether a published article is listed in the sitemaps. The one rule both sitemaps use: a published article is
 * listed unless it points its canonical at another URL, is marked noindex, or its URL is answered by the site folder's
 * redirects or 410s (config/redirects.json, config/gone.json: the proxy sends readers elsewhere before the page
 * renders, and a sitemap must not list a URL that redirects). Trashed posts never get here (the
 * content loader drops them, like drafts, review and future items). Members-only articles are listed: readers see a
 * public preview and the page carries the paywall markup search engines ask for. A new kind of hidden article (for
 * example private or password-protected posts) is left out here, and both sitemaps follow.
 */
export function isListedArticle(article: Article): boolean {
  return isSelfCanonical(article) && !article.frontmatter.noindex && !isRedirectedOrGone(article.path);
}

/** Whether a page from Admin → Pages is listed: every page that is not marked noindex (trashed pages never get here). */
export function isListedPage(page: Page): boolean {
  return !page.frontmatter.noindex;
}

/**
 * Canonical, indexable, published URLs only. Pages that render noindex (empty listings, thin taxonomy, tag pages,
 * search, pagination beyond page 1) are left out, and so is any URL the site folder redirects or answers 410
 * (isRedirectedOrGone), whatever kind of page it is.
 */
export async function sitemapEntries(now: Date = new Date()): Promise<SitemapEntry[]> {
  const query = { now, preview: false };
  const published = await getPublishedContent(query);
  const entries: SitemapEntry[] = [{ kind: "home", path: "/", title: "Home", lastModified: newest(published) }];

  for (const collection of collections) {
    const items = published.filter((a) => a.collection === collection);
    if (items.length > 0) entries.push({ kind: "collection", path: `/${collection}`, title: collectionLabels[collection], collection, lastModified: newest(items) });
  }
  for (const { slug: category, label } of await getCategories()) {
    if (await isCategoryIndexable(category, query)) {
      entries.push({ kind: "category", path: `/category/${category}`, title: label, category, lastModified: newest(await articlesInCategory(category, query)) });
    }
  }
  for (const author of await getAuthors()) {
    const items = published.filter((a) => a.frontmatter.author === author.slug);
    if (items.length > 0) entries.push({ kind: "author", path: author.path, title: author.frontmatter.name, lastModified: newest(items) });
  }
  for (const page of await getPages()) {
    if (!isListedPage(page)) continue;
    entries.push({ kind: "page", path: page.path, title: page.frontmatter.title, ...(page.frontmatter.updatedAt ? { lastModified: page.frontmatter.updatedAt } : {}) });
  }
  // Hire me (/hire-me) while it is switched on (Admin → Appearance → Hire me).
  const publishedConfig = (await getPublishedConfig()).config;
  if (publishedConfig.hireMe.enabled) entries.push({ kind: "hire-me", path: "/hire-me", title: "Hire me" });
  // The user manual while it is public (Admin → Appearance → General → Public user manual): its home page and one page
  // per guide. Questions are answered in full on the home page, so their own pages are noindex and not listed.
  if (publishedConfig.general.features.publicGuide) {
    entries.push({ kind: "guide", path: GUIDE_PUBLIC_BASE, title: "User manual" });
    for (const e of GUIDE) if (e.kind === "guide") entries.push({ kind: "guide", path: guideArticlePath(GUIDE_PUBLIC_BASE, e.id), title: e.title });
  }
  // The readers' sitemap is always served, but listed only while the footer links to it (Admin → Appearance → Footer →
  // Sitemap link): listed and linked from nowhere, the technical audit would report it as an orphan page.
  if (publishedConfig.footer.showSitemap) entries.push({ kind: "html-sitemap", path: HTML_SITEMAP_PATH, title: "Sitemap" });
  for (const article of published.filter(isListedArticle)) {
    const fm = article.frontmatter;
    entries.push({
      kind: "article",
      path: article.path,
      title: fm.title,
      lastModified: lastModified(article),
      collection: article.collection,
      category: fm.category,
      publishedAt: fm.publishedAt,
      // Image sitemap entry: the public cover image the article actually shows.
      ...(fm.featuredImage ? { image: fm.featuredImage.src } : {}),
    });
  }
  return entries.filter((e) => !isRedirectedOrGone(e.path));
}

/** /sitemap.xml (src/app/sitemap.ts). */
export async function buildSitemap(now: Date = new Date()): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = (await sitemapEntries(now)).map((e) => ({
    url: absoluteUrl(e.path),
    ...(e.lastModified ? { lastModified: e.lastModified } : {}),
    ...(e.image ? { images: [absoluteUrl(e.image)] } : {}),
  }));
  // One sitemap holds up to 50,000 URLs (sitemaps.org / Google). Far below that today; split with
  // generateSitemaps() and a sitemap index if it ever approaches the limit.
  if (entries.length > 45_000) (await import("@/lib/log")).log.warn("sitemap approaching the 50,000 URL limit", { urls: entries.length });
  return entries;
}
