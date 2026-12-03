import { notFound, permanentRedirect } from "next/navigation";
import { findRedirect } from "@/lib/redirects";
import { getCategoryMap } from "@/lib/categories";
import { collectionLabels, type Collection } from "@/config/taxonomy";
import { articlesInCategory, articlesWithTag, getAuthor, getPublishedContent, isCategoryIndexable, publishedTags, type Article } from "@/lib/content";
import { pinnedFirst } from "@/lib/content/pins";
import { getSiteConfig } from "@/lib/site-config";
import type { Listing } from "./listing";

const home = { name: "Home", path: "/" };

/** Articles per listing page (Admin → Appearance → Blog). */
async function listingPageSize(): Promise<number> {
  return (await getSiteConfig()).config.blog.listing.pageSize;
}

/**
 * Sticky posts (D-128): the listing order of the homepage lists and the collection and category pages. Pinned posts
 * (at most Appearance → Blog & articles → "Pinned posts at the top", empty = all) come first, then the rest by date.
 * Pagination runs on this combined order, so every post is on exactly one page. Tag and author pages, feeds and
 * sitemaps keep date order.
 */
async function withPins(articles: Article[]): Promise<Article[]> {
  return pinnedFirst(articles, (await getSiteConfig()).config.blog.listing.maxPinned);
}

/** A homepage list (Latest, Projects): the published posts of these collections, pinned posts first (D-128). */
export async function homeListing(collections: readonly Collection[], maxPinned: number | null, now?: Date): Promise<Article[]> {
  return pinnedFirst((await getPublishedContent({ now })).filter((a) => collections.includes(a.collection)), maxPinned, now);
}

export const collectionDescriptions: Record<Collection, string> = {
  blog:
    "Hands-on tutorials, deep dives and opinion on building and running AI, cloud and platform systems — Kubernetes, AWS, DevOps automation, observability and LLM tooling. Every post is written from real production work, with working code, configuration and the trade-offs behind each decision.",
  news:
    "Timely, sourced coverage of the releases, deprecations and security advisories that matter to engineers working with AI, cloud and cloud-native tooling. Each story links to its primary source, explains what changed and why it matters, and notes what you may need to do about it.",
  projects:
    "Engineering projects built end to end — from infrastructure as code and CI/CD pipelines to Kubernetes platforms and AI-powered applications. Each write-up covers the problem, the architecture, the tools chosen and the lessons learned along the way, with links to the source where it is public.",
};

/** Search-result titles and descriptions (≤160 characters); the longer intros above stay on the page. */
const collectionSeo: Record<Collection, { title: string; description: string }> = {
  blog: {
    title: "AI, Cloud and Kubernetes Engineering Guides",
    description: "Hands-on tutorials and deep dives on AI engineering, Kubernetes, AWS, DevOps and observability, written from real production work with working code.",
  },
  news: {
    title: "AI, Cloud and DevOps News for Engineers",
    description: "Sourced news on AI, cloud and cloud-native releases, deprecations and security advisories: what changed, why it matters and what to do about it.",
  },
  projects: {
    title: "Kubernetes, IaC and AI Engineering Projects",
    description: "End-to-end engineering projects, from Terraform and CI/CD pipelines to Kubernetes platforms and AI applications: architecture, tools and lessons learned.",
  },
};

/** The search page's own title and description ({title} and {description} in its template). */
export const SEARCH_PAGE = { title: "Search", description: "Search published articles, news and projects on Jithendar.com." };

export async function collectionListing(collection: Collection): Promise<Listing> {
  const articles = await withPins(await getPublishedContent({ collection }));
  return {
    pageSize: await listingPageSize(),
    title: collectionLabels[collection],
    description: collectionDescriptions[collection],
    seoTitle: collectionSeo[collection].title,
    seoDescription: collectionSeo[collection].description,
    basePath: `/${collection}`,
    crumbs: [home, { name: collectionLabels[collection], path: `/${collection}` }],
    articles,
    indexable: articles.length > 0,
  };
}

export async function categoryListing(slug: string): Promise<Listing> {
  const category = (await getCategoryMap()).get(slug);
  if (!category) {
    const moved = await findRedirect(`/category/${slug}`);
    if (moved) permanentRedirect(moved);
    notFound();
  }
  const byDate = await articlesInCategory(slug);
  return {
    pageSize: await listingPageSize(),
    title: category.label,
    description: category.intro,
    basePath: `/category/${slug}`,
    crumbs: [home, { name: category.label, path: `/category/${slug}` }],
    articles: await withPins(byDate),
    featured: hubFeatured(byDate, await getPublishedContent()),
    indexable: await isCategoryIndexable(slug),
    feedHref: `/category/${slug}/feed.xml`,
    template: { type: "category", category: category.label },
  };
}

/**
 * Topic hub: up to 3 articles of the category that the most published articles link to (internal-link graph).
 * Only for categories with ≥ 6 articles, and only articles with ≥ 2 inbound links; otherwise no featured row.
 */
export function hubFeatured(inCategory: Article[], all: Article[]): Article[] {
  if (inCategory.length < 6) return [];
  const inbound = new Map<string, number>();
  for (const a of all) {
    const seen = new Set<string>();
    for (const m of a.body.matchAll(/(?<!!)\[[^\]]*\]\((\/(?:blog|news|projects)\/[^)\s#?]+)/g)) {
      const p = m[1]!.replace(/\/+$/, "");
      if (p !== a.path && !seen.has(p)) {
        seen.add(p);
        inbound.set(p, (inbound.get(p) ?? 0) + 1);
      }
    }
  }
  return inCategory
    .map((a) => ({ a, n: inbound.get(a.path) ?? 0 }))
    .filter((x) => x.n >= 2)
    .sort((x, y) => y.n - x.n || Date.parse(y.a.frontmatter.publishedAt!) - Date.parse(x.a.frontmatter.publishedAt!))
    .slice(0, 3)
    .map((x) => x.a);
}

/** Tag pages have no editorial intro, so they are always noindex, follow. */
export async function tagListing(slug: string): Promise<Listing> {
  const tag = (await publishedTags()).find((t) => t.slug === slug);
  if (!tag) notFound();
  return {
    pageSize: await listingPageSize(),
    title: `#${tag.label}`,
    description: `Every article, news story and project on Jithendar.com tagged “${tag.label}”, newest first — tutorials, analysis and hands-on notes on ${tag.label} from real AI, cloud and platform engineering work.`,
    basePath: `/tag/${slug}`,
    crumbs: [home, { name: `#${tag.label}`, path: `/tag/${slug}` }],
    articles: await articlesWithTag(slug),
    indexable: false,
    template: { type: "tag" },
  };
}

export async function authorListing(slug: string): Promise<Listing> {
  const author = await getAuthor(slug);
  if (!author) notFound();
  const articles = (await getPublishedContent()).filter((a) => a.frontmatter.author === slug);
  return {
    pageSize: await listingPageSize(),
    title: author.frontmatter.name,
    description: `Articles and projects by ${author.frontmatter.name} on Jithendar.com.`,
    seoDescription: `Articles, news analysis and engineering projects by ${author.frontmatter.name}${author.frontmatter.jobTitle ? `, ${author.frontmatter.jobTitle},` : ""} on AI engineering, cloud, Kubernetes and platform engineering.`,
    basePath: author.path,
    crumbs: [home, { name: author.frontmatter.name, path: author.path }],
    articles,
    // An author page with no published work is thin content.
    indexable: articles.length > 0,
    template: { type: "author", author: author.frontmatter.name },
  };
}
