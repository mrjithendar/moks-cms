import { absoluteUrl, site, siteUrl } from "@/config/site";
import type { ContentType } from "@/config/taxonomy";
import type { Article, Author } from "@/lib/content";
import { faqItems, type FaqBlock } from "@/lib/mdx/faq-markup";
import { canonicalFor } from "./canonical";
import { ARTICLE_FRAGMENT, FAQ_FRAGMENT, pageNodeIds, parseCustomJsonLd, type PageIds } from "./custom-jsonld";
import type { SeoVideo } from "./video";

export type JsonLdObject = { "@context"?: "https://schema.org"; "@type": string | string[]; [key: string]: unknown };

/** Serialize for a <script type="application/ld+json"> block; escaping "<" prevents breaking out of the tag. */
export function serializeJsonLd(data: JsonLdObject | JsonLdObject[]): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export function personLd(author: Author): JsonLdObject {
  const fm = author.frontmatter;
  return {
    "@context": "https://schema.org",
    "@type": "Person",
    "@id": `${absoluteUrl(author.path)}#person`,
    name: fm.name,
    url: absoluteUrl(author.path),
    ...(fm.jobTitle ? { jobTitle: fm.jobTitle } : {}),
    ...(fm.sameAs.length > 0 ? { sameAs: fm.sameAs } : {}),
  };
}

export function organizationLd(): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${siteUrl()}/#organization`,
    name: site.publicationName,
    url: siteUrl(),
  };
}

export function websiteLd(): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${siteUrl()}/#website`,
    name: site.name,
    url: siteUrl(),
    inLanguage: site.language,
    publisher: { "@id": `${siteUrl()}/#organization` },
  };
}

export function profilePageLd(author: Author): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    url: absoluteUrl(author.path),
    mainEntity: personLd(author),
  };
}

const articleType: Record<ContentType, string> = {
  news: "NewsArticle",
  analysis: "NewsArticle",
  tutorial: "BlogPosting",
  opinion: "BlogPosting",
  curated: "BlogPosting",
  project: "CreativeWork",
};

/** The article node's @id (D-130): the page's own URL + #article. Custom JSON-LD may never define a node with it. */
export const articleNodeId = (article: Pick<Article, "path">) => `${absoluteUrl(article.path)}${ARTICLE_FRAGMENT}`;

/** Article markup. Every value mirrors what the article page renders; `section` is the category's display label. */
export function articleLd(article: Article, author: Author, section: string = article.frontmatter.category): JsonLdObject {
  const fm = article.frontmatter;
  const type = articleType[fm.contentType];
  const isArticle = type !== "CreativeWork";
  const image = fm.featuredImage
    ? { "@type": "ImageObject", url: absoluteUrl(fm.featuredImage.src), width: fm.featuredImage.width, height: fm.featuredImage.height }
    : undefined;
  return {
    "@context": "https://schema.org",
    "@type": type,
    "@id": articleNodeId(article),
    [isArticle ? "headline" : "name"]: fm.title,
    description: fm.description,
    url: canonicalFor(article),
    mainEntityOfPage: canonicalFor(article),
    inLanguage: site.language,
    datePublished: fm.publishedAt,
    ...(fm.updatedAt ? { dateModified: fm.updatedAt } : {}),
    author: { "@type": "Person", name: author.frontmatter.name, url: absoluteUrl(author.path) },
    publisher: { "@type": "Organization", name: site.publicationName, url: siteUrl() },
    ...(image ? { image } : {}),
    ...(isArticle ? { articleSection: section } : {}),
    ...(fm.tags.length > 0 ? { keywords: fm.tags.join(", ") } : {}),
    // Members-only: the markup search engines ask for on content behind a sign-in (the gated part is .members-only).
    ...(fm.membersOnly ? { isAccessibleForFree: false, hasPart: { "@type": "WebPageElement", isAccessibleForFree: false, cssSelector: ".members-only" } } : {}),
  };
}

export type Crumb = { name: string; path: string };

export function breadcrumbLd(crumbs: Crumb[]): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: absoluteUrl(crumb.path),
    })),
  };
}

/**
 * FAQPage for the FAQ blocks a page renders (D-130): each answered question with its answer, built from the same parse
 * as the visible FAQ section (lib/mdx/faq-markup.ts), so it says exactly what the page shows. Null without questions.
 * `path` is the page's own path; `url` its canonical URL.
 */
export function faqPageLd(path: string, blocks: FaqBlock[], url: string = absoluteUrl(path)): JsonLdObject | null {
  const items = faqItems(blocks);
  if (items.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${absoluteUrl(path)}${FAQ_FRAGMENT}`,
    url,
    inLanguage: site.language,
    mainEntity: items.map((i) => ({ "@type": "Question", name: i.question, acceptedAnswer: { "@type": "Answer", text: i.answerHtml } })),
  };
}

/** The ids custom JSON-LD on this article's page may not use (its own nodes, the publisher, the site, the author). */
export function articlePageIds(article: Pick<Article, "path" | "frontmatter">, author?: Pick<Author, "path">): PageIds {
  return pageNodeIds({ pageUrl: absoluteUrl(article.path), canonical: canonicalFor(article as Article), siteUrl: siteUrl(), authorUrl: author ? absoluteUrl(author.path) : undefined });
}

/** The post's custom JSON-LD nodes (D-130), checked again as the page is rendered; an invalid value adds nothing. */
export function customLd(article: Article, author: Author): JsonLdObject[] {
  const r = parseCustomJsonLd(article.frontmatter.customJsonLd, articlePageIds(article, author));
  return r.ok ? r.nodes : [];
}

/**
 * One video the article shows (lib/seo/video.ts decides which and with what values; /video-sitemap.xml lists the same).
 * Google requires name, thumbnailUrl and uploadDate; contentUrl (an upload) or embedUrl (a player) says where it plays.
 */
export function videoObjectLd(video: SeoVideo): JsonLdObject {
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: video.name,
    description: video.description,
    thumbnailUrl: [video.thumbnailUrl],
    uploadDate: video.uploadDate,
    ...(video.contentUrl ? { contentUrl: video.contentUrl } : {}),
    ...(video.embedUrl ? { embedUrl: video.embedUrl } : {}),
    ...(video.duration ? { duration: video.duration } : {}),
  };
}
