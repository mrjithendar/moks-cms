import { Uint8ArrayReader, ZipReader, type FileEntry } from "@zip.js/zip.js";
import { sql } from "drizzle-orm";
import { ZodError, type z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { entryText, isFile } from "../backup/archive";
import { getCategoryMap } from "../categories";
import { DISCUSSION_MODES, setDiscussionMode, type DiscussionMode } from "../comments";
import { invalidateContent } from "../content";
import { imageRefs } from "../images";
import { log } from "../log";
import { resolveImage } from "../media";
import { POST_FILE_MAX_BYTES } from "../post-files";
import { createPost, postInput, PostError, unsafeLinks, type Actor } from "../posts";
import { recordRevision } from "../revisions";
import { RESERVED_PAGE_SLUGS } from "../site-pages";
import { saveCategory } from "../taxonomy-admin";
import {
  CONTENT_EXPORT_VERSION,
  authorFileSchema,
  categoryFileSchema,
  classifyPath,
  importPageSchema,
  importPostSchema,
  manifestSchema,
  parseJsonFile,
  parseMarkdownFile,
} from "./format";

/**
 * Importing a content export (D-138, docs/CONTENT_EXPORT.md), Markdown or JSON variant. Everything it creates is a
 * draft nobody can see:
 * - every post becomes a new DRAFT (no publication date), whatever its file says; an existing post is never changed:
 *   a slug that is taken gets `-imported` (then `-imported-2`, …) and the report says so;
 * - pages have no draft state, so an imported page is created in the TRASH (Admin → Pages → Trash): restoring it is
 *   what publishes it;
 * - the posts' missing categories are created from categories.json; tags come with the posts;
 * - no account is created: a byline whose slug matches an author of this site keeps that author, any other is the
 *   importing admin's;
 * - redirects and media files are not imported (the report says what to do instead).
 * Every file is checked with zod (format.ts, then the post service's own schema); one bad file is reported and the
 * rest go on. Admins only; audited (content.import, and post.create / page.import per item).
 */

/** Text read from one archive in all: a zip of a few MB cannot unpack into gigabytes (technical guard). */
const MAX_TEXT_BYTES = 64 * 1024 * 1024;
const MAX_SIDE_FILE_BYTES = 8 * 1024 * 1024;
/**
 * Fields of a post file that the import sets itself, or that only mean something on the site that exported it (a pin
 * is a choice for that site's published listings, D-128: an imported draft is never pinned).
 */
const CONTROLLED = ["id", "version", "status", "publishedAt", "updatedAt", "createdAt", "savedAt", "deletedAt", "authorId", "author", "slug", "collection", "body", "pinned", "pinnedAt", "pinnedUntil"];

export type ImportItem = {
  file: string;
  kind: "post" | "page";
  status: "created" | "renamed" | "failed";
  title?: string;
  /** The slug it got here (renamed: not the file's). */
  slug?: string;
  originalSlug?: string;
  editHref?: string;
  author?: string;
  error?: string;
  issues?: string[];
  warnings: string[];
};

export type ImportReport = {
  source: string;
  version: number;
  variant: string;
  exportedFrom: string | null;
  items: ImportItem[];
  created: number;
  renamed: number;
  failed: number;
  categoriesCreated: string[];
  /** Categories not created, side files that could not be used. */
  problems: string[];
  newTags: string[];
  authors: { slug: string; mappedTo: string }[];
  notImported: string[];
};

class ImportError extends PostError {}

function freeSlug(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let slug = `${base}-imported`;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-imported-${n}`;
  return slug;
}

const zodIssues = (e: ZodError) => e.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`);

export async function importContent(actor: Actor, bytes: Uint8Array, source: string): Promise<ImportReport> {
  if (actor.role !== "admin") throw new PostError("Only admins can import content.", 403);
  const zip = new ZipReader(new Uint8ArrayReader(bytes));
  try {
    let entries: FileEntry[];
    try {
      entries = (await zip.getEntries({ filenameValidation: "strict", checkAmbiguity: true })).filter(isFile);
    } catch (error) {
      throw new ImportError(`This is not a zip file that can be read (${(error as Error).message}). Upload the .zip of a content export.`, 400);
    }
    return await importEntries(actor, entries, source);
  } finally {
    await zip.close().catch(() => undefined);
  }
}

async function importEntries(actor: Actor, entries: FileEntry[], source: string): Promise<ImportReport> {
  // The export's folder: the one that holds manifest.json (the zip's top level, or one folder down).
  const manifests = entries.filter((e) => /^([^/]+\/)?manifest\.json$/.test(e.filename)).sort((a, b) => a.filename.length - b.filename.length);
  if (!manifests.length) throw new ImportError("No manifest.json in the zip: this is not a content export (docs/CONTENT_EXPORT.md describes the format).", 400);
  const root = manifests[0]!.filename.slice(0, -"manifest.json".length);
  let budget = MAX_TEXT_BYTES;
  const read = async (e: FileEntry, max: number) => {
    if (e.encrypted) throw new Error("the file is encrypted");
    if (budget <= 0) throw new Error("the archive unpacks into more text than an import reads");
    const text = await entryText(e, undefined, Math.min(max, budget));
    budget -= Buffer.byteLength(text);
    return text;
  };
  const json = async (e: FileEntry, max: number): Promise<unknown> => JSON.parse(await read(e, max));

  let manifestRaw: unknown;
  try {
    manifestRaw = await json(manifests[0]!, MAX_SIDE_FILE_BYTES);
  } catch (error) {
    throw new ImportError(`manifest.json cannot be read: ${(error as Error).message}`, 400);
  }
  const manifest = manifestSchema.safeParse(manifestRaw);
  if (!manifest.success) throw new ImportError("manifest.json is not the manifest of a content export.", 400, zodIssues(manifest.error));
  const m = manifest.data;
  if (m.version > CONTENT_EXPORT_VERSION) throw new ImportError(`This export is format version ${m.version}; this site reads up to version ${CONTENT_EXPORT_VERSION}. Update moks-cms first.`, 400);

  const byPath = new Map(entries.filter((e) => e.filename.startsWith(root)).map((e) => [e.filename.slice(root.length), e]));
  const side = async <T>(name: string, schemaOf: z.ZodType<T>, problems: string[]): Promise<T | null> => {
    const e = byPath.get(name);
    if (!e) return null;
    try {
      const r = schemaOf.safeParse(await json(e, MAX_SIDE_FILE_BYTES));
      if (r.success) return r.data;
      problems.push(`${name} is not valid (${zodIssues(r.error).slice(0, 3).join("; ")}); it was not used`);
    } catch (error) {
      problems.push(`${name} cannot be read (${(error as Error).message}); it was not used`);
    }
    return null;
  };
  const problems: string[] = [];
  const categoriesFile = (await side("categories.json", categoryFileSchema, problems)) ?? [];
  const authorsFile = (await side("authors.json", authorFileSchema, problems)) ?? [];

  // Every post and page file, read and parsed first; nothing is written until all of them are known.
  type Parsed = { file: string; kind: "post" | "page"; fields: Record<string, unknown>; body: string };
  const parsed: Parsed[] = [];
  const items: ImportItem[] = [];
  const fail = (file: string, kind: "post" | "page", error: string, issues?: string[], title?: string) => items.push({ file, kind, status: "failed", error, issues, title, warnings: [] });
  for (const [path, e] of [...byPath].sort(([a], [b]) => a.localeCompare(b))) {
    const c = classifyPath(path);
    if (c.kind === "other") continue;
    try {
      const text = await read(e, POST_FILE_MAX_BYTES);
      const { fields, body } = c.ext === "json" ? parseJsonFile(text) : parseMarkdownFile(text);
      parsed.push({ file: path, kind: c.kind, fields, body });
    } catch (error) {
      fail(path, c.kind, `cannot be read: ${(error as Error).message}`);
    }
  }

  const db = await getDb();
  // Every slug in use, the trash included (a trashed post still holds its slug).
  const takenPosts = new Map<string, Set<string>>();
  for (const r of rowsOf<{ collection: string; slug: string }>(await db.execute(sql`select collection, slug from post`))) {
    if (!takenPosts.has(r.collection)) takenPosts.set(r.collection, new Set());
    takenPosts.get(r.collection)!.add(r.slug);
  }
  const knownTags = new Set(rowsOf<{ t: string }>(await db.execute(sql`select distinct unnest(tags) as t from post`)).map((r) => r.t));
  const profiles = new Map((await db.select({ slug: schema.authorProfile.slug, userId: schema.authorProfile.userId, name: schema.authorProfile.displayName }).from(schema.authorProfile)).map((p) => [p.slug, p]));
  const fileAuthors = new Map(authorsFile.map((a) => [a.slug, a.displayName ?? a.slug]));

  // Posts: decide every slug first, so related posts renamed by this import still point at each other.
  type Plan = Parsed & { collection: string; slug: string; newSlug: string; title: string; author: string | null };
  const plans: Plan[] = [];
  for (const p of parsed.filter((x) => x.kind === "post")) {
    const v = importPostSchema.safeParse(p.fields);
    if (!v.success) {
      fail(p.file, "post", "the front matter is not a post's", zodIssues(v.error), typeof p.fields.title === "string" ? p.fields.title : undefined);
      continue;
    }
    const taken = takenPosts.get(v.data.collection) ?? new Set<string>();
    takenPosts.set(v.data.collection, taken);
    const newSlug = freeSlug(v.data.slug, taken);
    taken.add(newSlug);
    plans.push({ ...p, collection: v.data.collection, slug: v.data.slug, newSlug, title: v.data.title, author: v.data.author ?? null });
  }
  const moved = new Map(plans.map((p) => [`${p.collection}/${p.slug}`, `${p.collection}/${p.newSlug}`]));
  const importing = new Set(moved.values());

  // Categories the posts need and this site lacks, from categories.json.
  const categoriesCreated: string[] = [];
  const known = await getCategoryMap();
  const needed = [...new Set(plans.map((p) => String(p.fields.category ?? "")).filter((c) => c && !known.has(c)))].sort();
  for (const slug of needed) {
    const c = categoriesFile.find((x) => x.slug === slug);
    if (!c) {
      problems.push(`${slug}: not in categories.json, so not created; create it in Posts → Categories, then edit the drafts that use it`);
      continue;
    }
    const base = { slug, label: c.label, intro: c.intro, icon: c.icon ?? "layers", tone: c.tone ?? "slate", sort: c.sort ?? 100 };
    try {
      try {
        await saveCategory(actor, null, base);
      } catch (error) {
        // An icon or colour this site does not have: the defaults, rather than no category at all.
        if (!(error instanceof PostError) || !error.issues.some((i) => /^(icon|tone):/.test(i))) throw error;
        await saveCategory(actor, null, { ...base, icon: "layers", tone: "slate" });
      }
      categoriesCreated.push(slug);
    } catch (error) {
      problems.push(`${slug}: not created (${error instanceof PostError ? [error.message, ...error.issues].join(" ") : "unexpected error"})`);
    }
  }

  const authors = new Map<string, string>();
  const newTags = new Set<string>();
  let created = 0;
  for (const p of plans) {
    const profile = p.author ? profiles.get(p.author) : undefined;
    const authorId = profile?.userId ?? actor.id;
    const byline = profile ? `${profile.name} (${profile.slug})` : "you (the importing admin)";
    if (p.author) authors.set(p.author, profile ? byline : `${byline}: no author with this slug here${fileAuthors.has(p.author) ? ` (${fileAuthors.get(p.author)} on the exporting site)` : ""}`);
    const fields = Object.fromEntries(Object.entries(p.fields).filter(([k]) => !CONTROLLED.includes(k)));
    const related = Array.isArray(p.fields.related) ? p.fields.related.map((r) => (typeof r === "string" ? (moved.get(r) ?? r) : r)) : p.fields.related;
    const raw = { ...fields, related, collection: p.collection, slug: p.newSlug, body: p.body, status: "draft", publishedAt: null, updatedAt: null };
    const checked = postInput.safeParse(raw);
    if (!checked.success) {
      fail(p.file, "post", "the post's fields are not valid", zodIssues(checked.error), p.title);
      continue;
    }
    try {
      const row = await createPost(actor, raw, { incompleteDrafts: true, authorId });
      created++;
      // The discussion setting is not an editor field: set as the comments page does (audited post.discussion).
      const discussion = p.fields.discussion as DiscussionMode;
      if (discussion !== row.discussion && DISCUSSION_MODES.includes(discussion)) await setDiscussionMode(actor, row.id, discussion);
      for (const t of row.tags) if (!knownTags.has(t)) newTags.add(t);
      const warnings = (row.warnings ?? []).filter((w) => {
        const ref = /^related: "([^"]+)" does not exist/.exec(w)?.[1];
        return !(ref && importing.has(ref));
      });
      items.push({
        file: p.file,
        kind: "post",
        status: p.newSlug === p.slug ? "created" : "renamed",
        title: row.title,
        slug: row.slug,
        originalSlug: p.newSlug === p.slug ? undefined : p.slug,
        editHref: `/admin/posts/${row.id}`,
        author: byline,
        warnings,
      });
    } catch (error) {
      if (error instanceof PostError) fail(p.file, "post", error.message, error.issues, p.title);
      else if (error instanceof ZodError) fail(p.file, "post", "the post's fields are not valid", zodIssues(error), p.title);
      else {
        log.error("content import: a post failed", { operation: "content_import", file: p.file, err: error });
        fail(p.file, "post", "Unexpected error (logged).", undefined, p.title);
      }
    }
  }

  // Pages: into the trash (no draft state), under a free slug.
  const takenPages = new Set([...rowsOf<{ slug: string }>(await db.execute(sql`select slug from page`)).map((r) => r.slug), ...RESERVED_PAGE_SLUGS]);
  for (const p of parsed.filter((x) => x.kind === "page")) {
    const r = await importPage(actor, db, p, takenPages);
    items.push(r);
    if (r.status !== "failed") created++;
  }

  if (created) invalidateContent();
  const notImported: string[] = [];
  const counts = (m.counts ?? {}) as Record<string, unknown>;
  if (byPath.has("redirects.json")) notImported.push(`Redirects (redirects.json${typeof counts.redirects === "number" ? `, ${counts.redirects}` : ""}) are not imported: a redirect changes live addresses, so add the ones you need yourself.`);
  if ([...byPath.keys()].some((k) => k.startsWith("media/"))) notImported.push("Media files are not imported. media/manifest.json lists each file the posts use with its URL: upload the ones you need to Media and update the drafts that refer to them (their warnings name the images that were not found).");
  const report: ImportReport = {
    source,
    version: m.version,
    variant: m.variant,
    exportedFrom: m.site?.url ?? null,
    items: items.sort((a, b) => a.file.localeCompare(b.file)),
    created,
    renamed: items.filter((i) => i.status === "renamed").length,
    failed: items.filter((i) => i.status === "failed").length,
    categoriesCreated,
    problems,
    newTags: [...newTags].sort(),
    authors: [...authors].sort(([a], [b]) => a.localeCompare(b)).map(([slug, mappedTo]) => ({ slug, mappedTo })),
    notImported,
  };
  await audit(actor, "content.import", source.slice(0, 200), {
    version: m.version,
    variant: m.variant,
    exportedFrom: report.exportedFrom,
    created: report.created,
    renamed: report.renamed,
    failed: report.failed,
    categoriesCreated,
    posts: items.filter((i) => i.kind === "post" && i.status !== "failed").length,
    pages: items.filter((i) => i.kind === "page" && i.status !== "failed").length,
  });
  log.info("content imported", { operation: "content_import", created: report.created, renamed: report.renamed, failed: report.failed });
  return report;
}

async function importPage(actor: Actor, db: Db, p: { file: string; fields: Record<string, unknown>; body: string }, taken: Set<string>): Promise<ImportItem> {
  const title = typeof p.fields.title === "string" ? p.fields.title : undefined;
  const v = importPageSchema.safeParse(p.fields);
  if (!v.success) return { file: p.file, kind: "page", status: "failed", error: "the front matter is not a page's", issues: zodIssues(v.error), title, warnings: [] };
  const f = v.data;
  if (p.body.length > 200_000) return { file: p.file, kind: "page", status: "failed", error: "the body is longer than 200,000 characters", title, warnings: [] };
  const unsafe = unsafeLinks(p.body);
  if (unsafe.length) return { file: p.file, kind: "page", status: "failed", error: "the page links with a scheme that is not allowed", issues: unsafe.map((l) => `body: link "${l}" uses a scheme that is not allowed`), title, warnings: [] };
  const warnings: string[] = [];
  for (const ref of imageRefs(p.body)) {
    if (!ref.alt?.trim()) warnings.push(`body: image ${ref.src} needs alt text`);
    if (/^(https?:)?\/\//i.test(ref.src)) warnings.push(`body: remote image ${ref.src} is not allowed; upload it to Media`);
    else if (!(await resolveImage(ref.src))) warnings.push(`body: image ${ref.src} not found`);
  }
  let featuredImage = f.featuredImage ?? null;
  if (featuredImage && !(await resolveImage(featuredImage.src))) {
    warnings.push(`featuredImage: ${featuredImage.src} not found on this site; the page has no cover image`);
    featuredImage = null;
  }
  const slug = freeSlug(f.slug, taken);
  taken.add(slug);
  const now = new Date();
  try {
    await db.transaction(async (tx) => {
      const within = tx as unknown as Db;
      const [row] = await tx
        .insert(schema.page)
        .values({
          slug,
          title: f.title,
          description: f.description,
          body: p.body,
          updatedAt: null,
          seoTitle: f.seoTitle?.trim() || null,
          seoDescription: f.seoDescription?.trim() || null,
          featuredImage: featuredImage as typeof schema.page.$inferInsert.featuredImage,
          noindex: f.noindex,
          sortOrder: f.sortOrder,
          savedAt: now,
          // Pages have no draft: in the trash, nobody sees it until an admin restores it.
          deletedAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw new PostError(`A page with slug "${slug}" already exists.`, 409);
      const { version: _v, ...snapshot } = row;
      void _v;
      await recordRevision(within, "page", row.slug, row.version, "import", snapshot, actor.id);
      await audit(actor, "page.import", row.slug, { from: p.file, trashed: true, ...(slug !== f.slug ? { originalSlug: f.slug } : {}) }, { db: within });
    });
  } catch (error) {
    if (error instanceof PostError) return { file: p.file, kind: "page", status: "failed", error: error.message, issues: error.issues, title, warnings };
    log.error("content import: a page failed", { operation: "content_import", file: p.file, err: error });
    return { file: p.file, kind: "page", status: "failed", error: "Unexpected error (logged).", title, warnings };
  }
  return { file: p.file, kind: "page", status: slug === f.slug ? "created" : "renamed", title: f.title, slug, originalSlug: slug === f.slug ? undefined : f.slug, editHref: "/admin/pages?view=trash", warnings: ["in the trash: restore it under Pages → Trash to publish it", ...warnings] };
}
