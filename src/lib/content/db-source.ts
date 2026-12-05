import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { toIsoOffset } from "@/lib/dates-iso";
import { log } from "@/lib/log";
import { aiLabels, mediaIdOf } from "@/lib/media-gen/labels";
import type { Article, Author, ContentStore, Page } from "./load";
import { authorFrontmatter, collectionSchema, pageFrontmatter } from "./schema";
import { collections, type Collection } from "@/config/taxonomy";

const iso = (d: Date | null) => (d ? toIsoOffset(d) : undefined);

const reported = new Map<string, string>();

/**
 * A post that fails validation is left out of the site. A scheduled or published one is a real problem (an error, once
 * per post and problem per process, not on every page load); a draft is often incomplete on purpose (an outline the
 * editorial calendar created, an AI draft without its description yet), so it is only noted at debug level. Until
 * 2026-11-24 every draft like that logged "invalid post skipped" at error level on every request.
 */
export function reportInvalidPost(id: string, status: string, issues: string[]) {
  const key = `${status}:${issues.join("|")}`;
  if (reported.get(id) === key) return;
  reported.set(id, key);
  if (reported.size > 5000) reported.clear();
  const fields = { postId: id, status, issues };
  if (status === "draft") log.debug("incomplete draft left out of the site", fields);
  else log.error("invalid post skipped", fields);
}

/** Load the whole publication from Postgres, re-validating every row with the same schema as files. */
export async function loadContentFromDb(): Promise<ContentStore> {
  const db = await getDb();
  const [postRows, authorRows, pageRows] = await Promise.all([
    db.select().from(schema.post),
    db
      .select({ profile: schema.authorProfile, name: schema.user.name, image: schema.user.image })
      .from(schema.authorProfile)
      .innerJoin(schema.user, eq(schema.user.id, schema.authorProfile.userId)),
    db.select().from(schema.page),
  ]);

  const authors = new Map<string, Author>();
  const authorSlugById = new Map<string, string>();
  for (const { profile, image } of authorRows) {
    const parsed = authorFrontmatter.safeParse({
      name: profile.displayName,
      slug: profile.slug,
      ...(profile.jobTitle ? { jobTitle: profile.jobTitle } : {}),
      sameAs: profile.sameAs,
      // The account's picture (an upload or the Google / GitHub one) is the author's photo.
      ...(image ? { image } : {}),
    });
    if (!parsed.success) {
      log.error("invalid author profile skipped", { userId: profile.userId });
      continue;
    }
    authorSlugById.set(profile.userId, profile.slug);
    authors.set(profile.slug, { slug: profile.slug, path: `/authors/${profile.slug}`, frontmatter: parsed.data, body: profile.bio, file: `db:author/${profile.userId}` });
  }

  // Covers an image model made, when the site labels them (D-143). A database without the column (before migration
  // 0067) or a failed read only means no labels.
  const aiCovers = await (async () => {
    const ids = [...new Set(postRows.map((r) => mediaIdOf(r.featuredImage?.src)).filter((x): x is string => Boolean(x)))];
    if (!ids.length || !(await aiLabels())) return new Set<string>();
    const rows = await db.select({ id: schema.media.id }).from(schema.media).where(and(inArray(schema.media.id, ids), eq(schema.media.aiGenerated, true)));
    return new Set(rows.map((r) => r.id));
  })().catch((err) => {
    log.warn("AI cover labels unavailable", { err });
    return new Set<string>();
  });

  const articles: Article[] = [];
  for (const row of postRows) {
    if (row.deletedAt || !(collections as readonly string[]).includes(row.collection)) continue;
    const collection = row.collection as Collection;
    const parsed = collectionSchema(collection).safeParse({
      title: row.title,
      slug: row.slug,
      description: row.description,
      author: authorSlugById.get(row.authorId) ?? "unknown-author",
      category: row.category,
      tags: row.tags,
      contentType: row.contentType,
      status: row.status,
      publishedAt: iso(row.publishedAt),
      updatedAt: iso(row.updatedAt),
      canonicalUrl: row.canonicalUrl ?? undefined,
      featuredImage: row.featuredImage ?? undefined,
      sources: row.sources,
      corrections: row.corrections,
      sponsored: row.sponsored,
      sponsor: row.sponsor ?? undefined,
      related: row.related,
      seoTitle: row.seoTitle ?? undefined,
      seoDescription: row.seoDescription ?? undefined,
      socialTitle: row.socialTitle ?? undefined,
      socialDescription: row.socialDescription ?? undefined,
      socialImage: row.socialImage ?? undefined,
      noindex: row.noindex,
      membersOnly: row.membersOnly,
      previewPercent: row.previewPercent ?? undefined,
      customJsonLd: row.customJsonLd ?? undefined,
    });
    if (!parsed.success || !authors.has(parsed.data.author)) {
      reportInvalidPost(row.id, row.status, parsed.success ? ["unknown author"] : parsed.error.issues.map((i) => i.message));
      continue;
    }
    // Sticky post (D-128): the listing layer decides whether the pin is still in force (lib/content/pins.ts).
    const pin = row.pinnedAt ? { at: row.pinnedAt.toISOString(), ...(row.pinnedUntil ? { until: row.pinnedUntil.toISOString() } : {}) } : undefined;
    const coverAi = aiCovers.has(mediaIdOf(row.featuredImage?.src) ?? "");
    articles.push({ id: row.id, collection, slug: row.slug, path: `/${collection}/${row.slug}`, frontmatter: parsed.data, body: row.body, file: `db:post/${row.id}`, ...(pin ? { pin } : {}), ...(coverAi ? { coverAiLabel: true } : {}) });
  }

  const pages = new Map<string, Page>();
  for (const row of pageRows) {
    if (row.deletedAt) continue;
    const parsed = pageFrontmatter.safeParse({
      title: row.title,
      slug: row.slug,
      description: row.description,
      updatedAt: iso(row.updatedAt),
      seoTitle: row.seoTitle ?? undefined,
      seoDescription: row.seoDescription ?? undefined,
      featuredImage: row.featuredImage ?? undefined,
      noindex: row.noindex,
      sortOrder: row.sortOrder,
    });
    if (!parsed.success) continue;
    pages.set(row.slug, { slug: row.slug, path: `/${row.slug}`, frontmatter: parsed.data, body: row.body, file: `db:page/${row.slug}` });
  }

  return { articles, authors, pages };
}
