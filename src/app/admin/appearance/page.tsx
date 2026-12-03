import type { Metadata } from "next";
import { getCategories } from "@/lib/categories";
import { getAuthors, getPages, getPublishedContent, publishedTags, type Article, type Author, type Page } from "@/lib/content";
import { siteUrl } from "@/config/site";
import { authorListing, categoryListing, SEARCH_PAGE, tagListing } from "@/lib/pages/listings";
import type { Listing } from "@/lib/pages/listing";
import type { TemplateSample, TemplateType } from "@/lib/seo/title-templates";
import { indexNowKey } from "@/lib/indexnow-key";
import { activeProviders } from "@/lib/integrations";
import { imageAlias } from "@/lib/media-gen/options";
import { mailConfigured } from "@/lib/mail";
import { requireRole } from "@/lib/session";
import { getDraft, getPublishedConfig } from "@/lib/site-config/store";
import { storageReady } from "@/lib/storage";
import { turnstileKeys } from "@/lib/turnstile";
import { effectiveEnv, runtimeAdsTxt, runtimeIntegrations } from "@/lib/runtime-settings";
import { AppearanceEditor, type EditorContext } from "./AppearanceEditor";

export const metadata: Metadata = { title: "Appearance" };
export const dynamic = "force-dynamic";

/**
 * Admin → Appearance (the site's design and identity; every other setting is in Settings). Admins only. The editor works on the shared private draft;
 * readers see changes only after "Publish".
 */
export default async function AppearancePage({ searchParams }: { searchParams: Promise<{ section?: string }> }) {
  await requireRole("admin");
  const [draft, published, categories, authors, pages, storage, mail, sp, articles] = await Promise.all([
    getDraft(),
    getPublishedConfig(),
    getCategories(),
    getAuthors(),
    getPages(),
    storageReady(),
    mailConfigured(),
    searchParams,
    getPublishedContent(),
  ]);
  const article = articles.find((a) => a.collection !== "projects");
  const [i, env, turnstile] = await Promise.all([runtimeIntegrations(), effectiveEnv(), turnstileKeys()]);
  // Status only: secrets are never sent to the browser, not even masked fragments.
  const ctx: EditorContext = {
    categories: categories.map((c) => ({ slug: c.slug, label: c.label })),
    authors: authors.map((a) => ({ slug: a.slug, name: a.frontmatter.name })),
    pages: pages.map((p) => ({ path: p.path, title: p.frontmatter.title })),
    // Pages to preview: one of each layout, using real content.
    samplePaths: [
      { path: "/", label: "Homepage" },
      { path: "/blog", label: "Articles listing" },
      ...(article ? [{ path: article.path, label: `Article: ${article.frontmatter.title.slice(0, 60)}` }] : []),
      ...(categories[0] ? [{ path: `/category/${categories[0].slug}`, label: `Topic: ${categories[0].label}` }] : []),
      ...(pages[0] ? [{ path: pages[0].path, label: `Page: ${pages[0].frontmatter.title}` }] : []),
      { path: "/search", label: "Search" },
    ],
    titleSamples: await titleSamples(articles, pages, categories, authors),
    published: published.config,
    publishedVersion: published.version,
    publishedAt: published.updatedAt?.toISOString() ?? null,
    status: {
      storage,
      mail,
      turnstile: Boolean(turnstile.siteKey && turnstile.secret),
      images: Boolean(await imageAlias()),
      oauth: await activeProviders(),
      googleVerification: i.verification.google.length,
      bingVerification: i.verification.bing.length,
      ga4: Boolean(env.GA4_MEASUREMENT_ID?.trim()),
      ga4Active: Boolean(i.ga4),
      adsense: i.adsense ? { slots: Object.values(i.adsense.slots).filter(Boolean).length, test: i.adsense.test } : null,
      adsTxt: Boolean(await runtimeAdsTxt()),
      consentDefault: i.consentDefault,
      indexNow: Boolean(await indexNowKey()),
    },
  };
  return (
    <AppearanceEditor
      initial={{ config: draft.config, version: draft.version, baseVersion: draft.baseVersion, updatedAt: draft.updatedAt?.toISOString() ?? null }}
      context={ctx}
      initialSection={sp.section}
    />
  );
}

/**
 * One real page of each type for the title template previews (SEO & integrations): its own title and description,
 * topic and author, as the public page passes them to the template. A placeholder where the site has none yet.
 */
async function titleSamples(articles: Article[], pages: Page[], categories: { slug: string; label: string }[], authors: Author[]): Promise<Record<TemplateType, TemplateSample>> {
  const host = new URL(siteUrl()).host;
  const labels = new Map(categories.map((c) => [c.slug, c.label]));
  const names = new Map(authors.map((a) => [a.slug, a.frontmatter.name]));
  const placeholder = (path: string, title: string): TemplateSample => ({ url: `${host}${path}`, title, description: "The description written for this page in the editor appears here." });
  const article = (collection: "blog" | "news" | "projects"): TemplateSample => {
    const a = articles.find((x) => x.collection === collection);
    if (!a) return { ...placeholder(`/${collection}/sample`, "A sample title"), category: categories[0]?.label, author: authors[0]?.frontmatter.name };
    return { url: `${host}${a.path}`, title: a.frontmatter.title, description: a.frontmatter.description, category: labels.get(a.frontmatter.category) ?? a.frontmatter.category, author: names.get(a.frontmatter.author) };
  };
  const listing = (l: Listing, extra: Partial<TemplateSample> = {}): TemplateSample => ({ url: `${host}${l.basePath}`, title: l.title, description: l.seoDescription ?? l.description, ...extra });
  const tag = (await publishedTags())[0];
  const page = pages[0];
  return {
    blog: article("blog"),
    news: article("news"),
    projects: article("projects"),
    pages: page ? { url: `${host}${page.path}`, title: page.frontmatter.title, description: page.frontmatter.description } : placeholder("/about", "About"),
    category: categories[0] ? listing(await categoryListing(categories[0].slug), { category: categories[0].label }) : placeholder("/category/sample", "Sample topic"),
    tag: tag ? listing(await tagListing(tag.slug)) : placeholder("/tag/sample", "#sample"),
    author: authors[0] ? listing(await authorListing(authors[0].slug), { author: authors[0].frontmatter.name }) : placeholder("/authors/sample", "Author name"),
    search: { url: `${host}/search`, ...SEARCH_PAGE },
  };
}
