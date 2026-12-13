import { z } from "zod";
import {
  allowedTypes,
  contentTypeKeys,
  typesRequiringSources,
  type Collection,
} from "@/config/taxonomy";

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be kebab-case");

/** Slugs that would collide with listing routes (/blog/page/2, /blog/feed.xml). */
const RESERVED_SLUGS = new Set(["page", "feed", "category", "tag"]);
const articleSlug = slug.refine((s) => !RESERVED_SLUGS.has(s), "is reserved for a route");

/** Explicit related article, written as "<collection>/<slug>". */
const relatedRef = z.string().regex(/^(blog|news|projects)\/[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must look like "blog/my-post"');

/** ISO 8601 date-time that carries an explicit offset (Z or ±hh:mm). */
export const isoDateTime = z.iso.datetime({ offset: true, local: false });

/**
 * A cited source. Many web pages name no publisher, so an empty or missing one is valid (D-188): "" (what the editor's
 * "Title | URL |" line and the research briefs store) is read as absent and the page shows the title alone.
 */
const source = z.strictObject({
  title: z.string().min(1),
  url: z.url({ protocol: /^https?$/ }),
  publisher: z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), z.string().trim().min(1).optional()),
});

const featuredImage = z.strictObject({
  src: z
    .string()
    .regex(/^(\/images\/[^?#]+\.(jpe?g|png|webp|avif)|\/media\/[0-9a-f-]{36}\/[^/?#]+)$/i, "must be a /images/... file or an uploaded /media/... image"),
  alt: z.string().min(1, "alt text is required"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Focal point (0–100 %) kept in view when the cover is cropped; default centre. */
  focalX: z.number().min(0).max(100).optional(),
  focalY: z.number().min(0).max(100).optional(),
});

export const articleFrontmatter = z
  .strictObject({
    title: z.string().min(10).max(110),
    slug: articleSlug,
    description: z.string().min(50).max(160),
    author: slug,
    // Existence is checked against the live category list by the loader / post service.
    category: slug,
    tags: z
      .array(z.string().trim().min(1))
      .default([])
      .transform((tags) => [...new Set(tags.map((t) => t.toLowerCase()))]),
    contentType: z.enum(contentTypeKeys),
    /** scheduled = published automatically at publishedAt by the server (see lib/scheduler.ts). */
    status: z.enum(["draft", "review", "scheduled", "published", "archived"]),
    publishedAt: isoDateTime.optional(),
    updatedAt: isoDateTime.optional(),
    canonicalUrl: z.url({ protocol: /^https$/ }).optional(),
    featuredImage: featuredImage.optional(),
    sources: z.array(source).default([]),
    corrections: z.array(z.strictObject({ date: isoDateTime, note: z.string().min(1) })).default([]),
    sponsored: z.boolean().default(false),
    sponsor: z.string().min(1).optional(),
    related: z.array(relatedRef).default([]),
    /** Search-result overrides (fall back to title/description). */
    seoTitle: z.string().trim().min(10).max(110).optional(),
    seoDescription: z.string().trim().min(50).max(160).optional(),
    /** Social-card overrides (fall back to the SEO values, then title/description/cover). */
    socialTitle: z.string().trim().min(10).max(110).optional(),
    socialDescription: z.string().trim().min(20).max(200).optional(),
    socialImage: featuredImage.optional(),
    /** Published but excluded from search engines (noindex + left out of sitemaps). */
    noindex: z.boolean().default(false),
    /** Members only: signed-out readers get the first part and a sign-in prompt (lib/members.ts). */
    membersOnly: z.boolean().default(false),
    /** Percent of a members-only article that is public; the site default when absent. */
    previewPercent: z.number().int().min(5).max(95).optional(),
    /**
     * Extra schema.org JSON-LD for this post (D-130), as typed in the editor. Checked when saved and again when the page
     * is rendered (lib/seo/custom-jsonld.ts), not here: a value a later rule refuses must not take the post off the site.
     */
    customJsonLd: z.string().optional(),
  })
  .superRefine((fm, ctx) => {
    if ((fm.status === "published" || fm.status === "scheduled") && !fm.publishedAt) {
      ctx.addIssue({ code: "custom", path: ["publishedAt"], message: `required when status is ${fm.status}` });
    }
    if (fm.updatedAt && !fm.publishedAt) {
      ctx.addIssue({ code: "custom", path: ["updatedAt"], message: "requires publishedAt" });
    }
    if (fm.updatedAt && fm.publishedAt && Date.parse(fm.updatedAt) < Date.parse(fm.publishedAt)) {
      ctx.addIssue({ code: "custom", path: ["updatedAt"], message: "must be on or after publishedAt" });
    }
    if (typesRequiringSources.includes(fm.contentType) && fm.sources.length === 0) {
      ctx.addIssue({ code: "custom", path: ["sources"], message: `at least one source is required for ${fm.contentType}` });
    }
    if (fm.sponsored && !fm.sponsor) {
      ctx.addIssue({ code: "custom", path: ["sponsor"], message: "required when sponsored is true" });
    }
    if (!fm.sponsored && fm.sponsor) {
      ctx.addIssue({ code: "custom", path: ["sponsored"], message: "must be true when sponsor is set" });
    }
  });

export type ArticleFrontmatter = z.output<typeof articleFrontmatter>;

/** Collection-specific rule layered on top of the shared schema. */
export function collectionSchema(collection: Collection) {
  return articleFrontmatter.superRefine((fm, ctx) => {
    if (!allowedTypes[collection].includes(fm.contentType)) {
      ctx.addIssue({
        code: "custom",
        path: ["contentType"],
        message: `"${fm.contentType}" is not allowed in ${collection} (allowed: ${allowedTypes[collection].join(", ")})`,
      });
    }
  });
}

export const authorFrontmatter = z.strictObject({
  name: z.string().min(1),
  slug,
  jobTitle: z.string().min(1).optional(),
  url: z.url({ protocol: /^https$/ }).optional(),
  sameAs: z.array(z.url({ protocol: /^https$/ })).default([]),
  /**
   * The author's photo: an upload from the media library (`/media/…`) or, for a profile in the database, the
   * account's own picture. Anything else is ignored when drawn (lib/avatar-url.ts), and initials are shown instead.
   */
  image: z.string().min(1).optional(),
});

export type AuthorFrontmatter = z.output<typeof authorFrontmatter>;

/** Standalone site pages (about, policies) in content/pages/. */
export const pageFrontmatter = z.strictObject({
  title: z.string().min(2).max(110),
  slug,
  description: z.string().min(50).max(160),
  updatedAt: isoDateTime.optional(),
  seoTitle: z.string().trim().min(2).max(110).optional(),
  seoDescription: z.string().trim().min(50).max(160).optional(),
  /** Shown under the page header and used as the social sharing image. */
  featuredImage: featuredImage.optional(),
  noindex: z.boolean().default(false),
  sortOrder: z.number().int().default(100),
});

export type PageFrontmatter = z.output<typeof pageFrontmatter>;
