import { TextReader, ZipWriter } from "@zip.js/zip.js";
import { and, asc, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { collections } from "@/config/taxonomy";
import { absoluteUrl, PRODUCTION_HOST, siteUrl } from "@/config/site";
import { getDb, schema } from "@/db";
import "../backup/archive"; // configures zip.js (no Web Workers on the server)
import type { ObjectStore } from "../backup/store";
import { imageRefs } from "../images";
import { log } from "../log";
import {
  AUTHOR_EXCLUDED,
  CONTENT_EXPORT_FORMAT,
  CONTENT_EXPORT_VERSION,
  MEDIA_FIELDS,
  PAGE_EXCLUDED,
  POST_EXCLUDED,
  dateRange,
  excludedColumns,
  exportName,
  exportReadme,
  fieldsOf,
  mediaFilePath,
  pageFields,
  pagePath,
  plain,
  postFields,
  postPath,
  toJsonFile,
  toMarkdownFile,
  type ExportCounts,
  type ExportManifest,
  type ExportOptions,
} from "./format";

/**
 * Building a content export (D-138): what the options select, read from the database, turned into the files of
 * docs/CONTENT_EXPORT.md and written to a zip. Without media files the zip is streamed straight to the admin's browser
 * (app/api/admin/content-export/route.ts); with them a background job writes it to the bucket (./jobs.ts).
 *
 * Only the content tables and the public author profiles are read: never `user`, `account`, `session`, API keys,
 * settings or anything sealed, so an export cannot hold an email address, a password hash, a token or a secret.
 */

export type ExportFile = { path: string; text: string };
type MediaRow = typeof schema.media.$inferSelect;
export type MediaRef = { row: MediaRow; usedBy: string[] };

export type BuiltExport = {
  /** The zip's file name; its top folder is the same without `.zip`. */
  name: string;
  root: string;
  options: ExportOptions;
  generatedAt: Date;
  /** Posts, pages, categories, tags, authors and redirects, in archive order. */
  files: ExportFile[];
  media: MediaRef[];
  missingMedia: { id: string; usedBy: string[] }[];
  siteImages: { path: string; url: string; usedBy: string[] }[];
  counts: Omit<ExportCounts, "mediaFiles">;
};

export type ExportProgress = { phase: string; message: string; done?: number; total?: number; bytes?: number };

const MEDIA_REF = /\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//g;

/** Media ids and /images/… files a post or page uses: in its body (images, videos, links) and its cover images. */
function referencesOf(body: string, images: unknown[]): { media: string[]; siteImages: string[] } {
  const media = new Set<string>();
  const site = new Set<string>();
  const srcs = [...images.map((i) => (i && typeof i === "object" ? (i as { src?: unknown }).src : null)), ...imageRefs(body).map((r) => r.src)];
  for (const m of body.matchAll(MEDIA_REF)) media.add(m[1]!);
  for (const src of srcs) {
    if (typeof src !== "string") continue;
    const id = /^\/media\/([0-9a-f-]{36})\//.exec(src)?.[1];
    if (id) media.add(id);
    else if (src.startsWith("/images/")) site.add(src.split(/[?#]/)[0]!);
  }
  return { media: [...media], siteImages: [...site] };
}

export async function buildExport(options: ExportOptions, now = new Date()): Promise<BuiltExport> {
  const db = await getDb();
  const { from, to } = dateRange(options);
  const wanted = collections.filter((c) => options.scopes.includes(c));
  const within = (column: SQL) => [from ? sql`${column} >= ${from.toISOString()}` : undefined, to ? sql`${column} <= ${to.toISOString()}` : undefined];

  // Posts: chosen collections and statuses, never the trash. The date is the publication date, or for a post never
  // published the day it was created.
  const posts = wanted.length
    ? await db
        .select()
        .from(schema.post)
        .where(and(inArray(schema.post.collection, wanted), inArray(schema.post.status, options.statuses), isNull(schema.post.deletedAt), ...within(sql`coalesce(${schema.post.publishedAt}, ${schema.post.createdAt})`)))
        .orderBy(asc(schema.post.collection), asc(schema.post.slug))
    : [];
  // Pages have no status; the date is their last update (or save).
  const pages = options.scopes.includes("pages")
    ? await db
        .select()
        .from(schema.page)
        .where(and(isNull(schema.page.deletedAt), ...within(sql`coalesce(${schema.page.updatedAt}, ${schema.page.savedAt})`)))
        .orderBy(asc(schema.page.sortOrder), asc(schema.page.slug))
    : [];

  const authorIds = [...new Set(posts.map((p) => p.authorId))];
  const profiles = authorIds.length ? await db.select().from(schema.authorProfile).where(inArray(schema.authorProfile.userId, authorIds)).orderBy(asc(schema.authorProfile.slug)) : [];
  const slugOf = new Map(profiles.map((p) => [p.userId, p.slug]));
  const categories = await db.select().from(schema.category).orderBy(asc(schema.category.sort), asc(schema.category.slug));
  const redirects = await db.select().from(schema.redirect).orderBy(asc(schema.redirect.fromPath));

  const name = exportName(PRODUCTION_HOST, now);
  const root = name.replace(/\.zip$/, "");
  const files: ExportFile[] = [];
  const mediaUse = new Map<string, string[]>();
  const siteUse = new Map<string, string[]>();
  const used = (path: string, refs: ReturnType<typeof referencesOf>) => {
    for (const id of refs.media) mediaUse.set(id, [...(mediaUse.get(id) ?? []), path]);
    for (const src of refs.siteImages) siteUse.set(src, [...(siteUse.get(src) ?? []), path]);
  };
  const render = (fields: Record<string, unknown>, body: string) => (options.variant === "json" ? toJsonFile(fields, body) : toMarkdownFile(fields, body));

  for (const p of posts) {
    const path = postPath(options.variant, p.collection, p.slug);
    files.push({ path, text: render(postFields(p, slugOf.get(p.authorId) ?? null), p.body) });
    used(path, referencesOf(p.body, [p.featuredImage, p.socialImage]));
  }
  for (const g of pages) {
    const path = pagePath(options.variant, g.slug);
    files.push({ path, text: render(pageFields(g), g.body) });
    used(path, referencesOf(g.body, [g.featuredImage]));
  }

  const tagCount = new Map<string, number>();
  for (const p of posts) for (const t of p.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  const tags = [...tagCount].sort(([a], [b]) => a.localeCompare(b)).map(([tag, n]) => ({ tag, posts: n }));
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  files.push({ path: "categories.json", text: json(categories.map((c) => fieldsOf(schema.category, c, {}))) });
  files.push({ path: "tags.json", text: json(tags) });
  files.push({ path: "authors.json", text: json(profiles.map((a) => fieldsOf(schema.authorProfile, a, AUTHOR_EXCLUDED))) });
  files.push({ path: "redirects.json", text: json(redirects.map((r) => fieldsOf(schema.redirect, r, {}))) });

  const ids = [...mediaUse.keys()];
  const rows = ids.length ? await db.select().from(schema.media).where(inArray(schema.media.id, ids)).orderBy(asc(schema.media.createdAt)) : [];
  const found = new Set(rows.map((r) => r.id));
  return {
    name,
    root,
    options,
    generatedAt: now,
    files,
    media: rows.map((row) => ({ row, usedBy: mediaUse.get(row.id) ?? [] })),
    missingMedia: ids.filter((id) => !found.has(id)).map((id) => ({ id, usedBy: mediaUse.get(id) ?? [] })),
    siteImages: [...siteUse].sort(([a], [b]) => a.localeCompare(b)).map(([path, usedBy]) => ({ path, url: absoluteUrl(path), usedBy })),
    counts: { posts: posts.length, pages: pages.length, categories: categories.length, tags: tags.length, authors: profiles.length, redirects: redirects.length, media: rows.length },
  };
}

/** A media library item as the manifest lists it: its public fields, its URL and, when included, its file. */
function mediaEntry(r: MediaRef, file: string | null) {
  const row = r.row as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of MEDIA_FIELDS) out[k] = plain(row[k]);
  return { ...out, sha256: r.row.checksumSha256, url: absoluteUrl(`/media/${r.row.id}/${r.row.filename}`), file, usedBy: r.usedBy };
}

export function manifestOf(built: BuiltExport, mediaFiles: number): ExportManifest {
  const o = built.options;
  return {
    format: CONTENT_EXPORT_FORMAT,
    version: CONTENT_EXPORT_VERSION,
    variant: o.variant,
    generator: "moks-cms",
    generatedAt: built.generatedAt.toISOString(),
    site: { url: siteUrl(), host: PRODUCTION_HOST },
    filters: { scopes: o.scopes, statuses: o.statuses, from: o.from, to: o.to },
    includesMediaFiles: mediaFiles > 0,
    counts: { ...built.counts, mediaFiles },
    fields: { post: Object.keys(postFields({}, null)), page: Object.keys(pageFields({})) },
    excluded: { post: excludedColumns(schema.post, POST_EXCLUDED), page: excludedColumns(schema.page, PAGE_EXCLUDED) },
  };
}

/** Already-compressed media (images, video, audio) is stored as it is; documents are deflated. */
const storedAsIs = (contentType: string) => /^(image|video|audio)\//.test(contentType) && contentType !== "image/svg+xml";

export type WriteOptions = {
  /** The media bucket, to copy the files into the zip; without it only the manifest lists them. */
  media?: ObjectStore;
  progress?: (p: ExportProgress) => void;
  /** Asked between files; true stops the export (ExportCancelled). */
  cancelled?: () => Promise<boolean>;
};

export class ExportCancelled extends Error {}

/** Write the export into `zip` (not closed here). Returns the manifest written and what could not be included. */
export async function writeExport(zip: ZipWriter<unknown>, built: BuiltExport, opts: WriteOptions = {}): Promise<{ manifest: ExportManifest; warnings: string[] }> {
  const at = built.generatedAt;
  const add = (path: string, text: string) => zip.add(`${built.root}/${path}`, new TextReader(text), { level: 6, lastModDate: at });
  const withFiles = Boolean(opts.media && built.options.includeMedia);
  const total = built.files.length + (withFiles ? built.media.length : 0);
  const warnings: string[] = [];
  let done = 0;
  let bytes = 0;
  const stop = async () => {
    if (opts.cancelled && (await opts.cancelled())) throw new ExportCancelled("Stopped by an admin.");
  };

  await add("README.txt", exportReadme(manifestOf(built, withFiles ? built.media.length : 0)));
  opts.progress?.({ phase: "content", message: `Writing ${built.counts.posts} post(s) and ${built.counts.pages} page(s)`, done, total });
  for (const f of built.files) {
    await add(f.path, f.text);
    done++;
    if (done % 50 === 0) {
      opts.progress?.({ phase: "content", message: `Wrote ${done} of ${built.files.length} files`, done, total });
      await stop();
    }
  }

  const entries: ReturnType<typeof mediaEntry>[] = [];
  let included = 0;
  for (const m of built.media) {
    let file: string | null = null;
    if (withFiles && m.row.status === "ready") {
      await stop();
      opts.progress?.({ phase: "media", message: `Media file ${done - built.files.length + 1} of ${built.media.length}: ${m.row.filename}`, done, total, bytes });
      const r = await opts.media!.read(m.row.storageKey);
      if (r) {
        file = mediaFilePath(m.row.id, m.row.filename);
        await zip.add(`${built.root}/${file}`, r.body, { level: storedAsIs(m.row.contentType) ? 0 : 6, lastModDate: m.row.createdAt });
        bytes += m.row.sizeBytes;
        included++;
      } else warnings.push(`${m.row.filename} (${m.row.id}) is not in the bucket; listed without its file`);
    } else if (withFiles) warnings.push(`${m.row.filename} (${m.row.id}) is not a finished upload; listed without its file`);
    if (withFiles) done++;
    entries.push(mediaEntry(m, file));
  }
  if (built.missingMedia.length) warnings.push(`${built.missingMedia.length} media reference(s) point to files this site no longer has (listed under "missing" in media/manifest.json)`);
  await add(
    "media/manifest.json",
    `${JSON.stringify({ media: entries, missing: built.missingMedia, siteImages: built.siteImages, note: built.siteImages.length ? "Site images (/images/…) belong to the site's repository and are listed with their URLs only." : undefined }, null, 2)}\n`,
  );
  const manifest = manifestOf(built, included);
  await add("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);
  opts.progress?.({ phase: "finishing", message: "Finishing the archive", done: total, total, bytes });
  return { manifest, warnings };
}

/** The zip of an export without media files, as a stream for the response (nothing is stored anywhere). */
export function streamExport(built: BuiltExport): ReadableStream<Uint8Array> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  void (async () => {
    try {
      const zip = new ZipWriter(writable, { keepOrder: true });
      await writeExport(zip, { ...built, options: { ...built.options, includeMedia: false } });
      await zip.close();
    } catch (error) {
      log.warn("content export download stopped", { operation: "content_export", err: error });
      await writable.abort(error).catch(() => undefined);
    }
  })();
  return readable;
}
