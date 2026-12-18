import { and, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { isContentPreview } from "@/config/site";
import { collections, type Collection } from "@/config/taxonomy";
import { getDb, schema, type Db } from "@/db";
import { audit } from "./audit";
import type { Role } from "./auth";
import { invalidateContent } from "./content";
import { pinActive } from "./content/pins";
import { collectionSchema, isoDateTime } from "./content/schema";
import { getCategoryMap } from "./categories";
import { recordRedirect } from "./redirects";
import { imageRefs } from "./images";
import { resolveImage } from "./media";
import { toIsoOffset } from "./dates-iso";
import { queueCdnPurge } from "./cdn-purge";
import { queueIndexNow } from "./indexnow";
import { log } from "./log";
import { queueRagSync, syncable } from "./rag/sync";
import { pageNodeIds, parseCustomJsonLd } from "./seo/custom-jsonld";
import { clearAutosave, recordRevision } from "./revisions";
import { FOCUS_KEYPHRASE_MAX } from "./seo/field-limits";
import { changedDuplicateFields, duplicateIssues, findDuplicatePosts, isLiveStatus, onlyFields, type DuplicatePost } from "./post-duplicates";
import { notPreparingFromGit } from "./editorial/git-import";
import type { ApprovalSource } from "./editorial/publication";

export type Actor = { id: string; role: Role; label: string };

export const postInput = z.object({
  collection: z.enum(collections),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  body: z.string().max(200_000).default(""),
  category: z.string(),
  tags: z.array(z.string()).default([]),
  contentType: z.string(),
  status: z.enum(["draft", "review", "scheduled", "published", "archived"]).default("draft"),
  publishedAt: isoDateTime.nullish(),
  updatedAt: isoDateTime.nullish(),
  canonicalUrl: z.string().nullish(),
  featuredImage: z
    .object({ src: z.string(), alt: z.string(), width: z.number(), height: z.number(), focalX: z.number().min(0).max(100).optional(), focalY: z.number().min(0).max(100).optional() })
    .nullish(),
  sources: z.array(z.object({ title: z.string(), url: z.string(), publisher: z.string().default("") })).default([]),
  corrections: z.array(z.object({ date: z.string(), note: z.string() })).default([]),
  sponsored: z.boolean().default(false),
  sponsor: z.string().nullish(),
  related: z.array(z.string()).default([]),
  seoTitle: z.string().nullish(),
  seoDescription: z.string().nullish(),
  /** The editor's focus keyphrase (D-134). Stored on the row only: readers never see it, so it is not frontmatter. */
  focusKeyphrase: z.string().max(FOCUS_KEYPHRASE_MAX, `The focus keyphrase can be at most ${FOCUS_KEYPHRASE_MAX} characters.`).nullish(),
  socialTitle: z.string().nullish(),
  socialDescription: z.string().nullish(),
  socialImage: z.object({ src: z.string(), alt: z.string(), width: z.number(), height: z.number(), focalX: z.number().min(0).max(100).optional(), focalY: z.number().min(0).max(100).optional() }).nullish(),
  noindex: z.boolean().default(false),
  membersOnly: z.boolean().default(false),
  previewPercent: z.number().int().min(5, "The members preview must be 5–95 %.").max(95, "The members preview must be 5–95 %.").nullish(),
  /** One of the site's key articles (D-127). Stored on the row only: readers never see it, so it is not frontmatter. */
  cornerstone: z.boolean().default(false),
  /** Extra schema.org JSON-LD (D-130). The real limits (16 KiB, allowed types, ids) are checked in validate(). */
  customJsonLd: z.string().max(200_000).nullish(),
});

export type PostInput = z.input<typeof postInput>;
type ParsedInput = z.output<typeof postInput>;
export type PostRow = typeof schema.post.$inferSelect;

/**
 * Sticky posts (D-128): what the editor and the API send to pin a post. Not frontmatter and not part of postInput (which
 * drops these keys), so a save that does not send them leaves the pin as it is.
 */
const pinInput = z.object({ pinned: z.boolean().optional(), pinnedUntil: isoDateTime.nullish() });
type PinColumns = { pinnedAt: Date | null; pinnedUntil: Date | null };
/** Whole seconds: the editor round-trips times without milliseconds, which must not count as a change. */
const seconds = (d: Date | null) => (d ? Math.floor(d.getTime() / 1000) : null);

/**
 * The pin columns after a save (D-128). Fields not sent keep their values. A new pin, or one renewed after it ended,
 * takes the current time (pinned order: most recently pinned first); a pin in force keeps its time, so saving a pinned
 * post never moves it. Only admins pin, unpin or change the end: they decide what listings lead with. Authors save their
 * posts with the pin untouched. A new end must be in the future; a stored end that has passed never blocks a save.
 */
function pinColumns(actor: Actor, raw: unknown, current: PostRow | null, now = new Date()): PinColumns {
  const parsed = pinInput.safeParse(typeof raw === "object" && raw ? raw : {});
  if (!parsed.success) throw new PostError("The post is not valid.", 400, parsed.error.issues.map((i) => `${i.path.join(".") || "post"}: ${i.message}`));
  const was: PinColumns = { pinnedAt: current?.pinnedAt ?? null, pinnedUntil: current?.pinnedUntil ?? null };
  const pinned = parsed.data.pinned ?? was.pinnedAt !== null;
  const sent = parsed.data.pinnedUntil;
  const until = !pinned ? null : sent === undefined ? was.pinnedUntil : sent === null ? null : new Date(seconds(new Date(sent))! * 1000);
  if (pinned === (was.pinnedAt !== null) && seconds(until) === seconds(was.pinnedUntil)) return was;
  if (actor.role !== "admin") throw new PostError("Only admins can pin or unpin posts, or change when a pin ends.", 403);
  if (until && until.getTime() <= now.getTime()) throw new PostError("The post is not valid.", 400, ["pinnedUntil: the pin must end in the future (leave it empty to keep the post pinned until you unpin it)"]);
  const inForce = was.pinnedAt !== null && pinActive(was.pinnedAt, was.pinnedUntil, now);
  return { pinnedAt: pinned ? (inForce ? was.pinnedAt : now) : null, pinnedUntil: until };
}

/** The pin or its end changed (D-128). */
function pinChanged(before: PinColumns, after: PinColumns): boolean {
  return seconds(before.pinnedAt) !== seconds(after.pinnedAt) || seconds(before.pinnedUntil) !== seconds(after.pinnedUntil);
}

export class PostError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

/** The post repeats the title or meta description of a live post (lib/post-duplicates.ts). `duplicates` names them. */
export class DuplicatePostError extends PostError {
  constructor(readonly duplicates: DuplicatePost[]) {
    super("Another post already has this title or meta description.", 409, duplicateIssues(duplicates));
  }
}

/**
 * Duplicate posts (lib/post-duplicates.ts): when the check runs and what it does with a match.
 * - A save that makes a post live (published or scheduled, a new post or an existing one) is refused.
 * - A live post that stays live is only checked for the field the save changes (title or description): an edit never
 *   fails on a duplicate that was already there. Posts that were duplicates before this check can still be edited,
 *   unpublished or archived.
 * - A draft or a post in review, made or saved by a person (the editor, a content import) or by a crew: a "to fix"
 *   warning, never refused. Publishing is the gate, so nobody is stopped from writing.
 * - `refuseDuplicates` (the API's POST /api/v1/posts and file pushes, lib/post-files.ts): a new draft is refused too
 *   (409, naming the post to update). A machine would otherwise make the second copy and nobody would read the warning.
 * - `allowDuplicate` from an admin (the editor's "Publish this copy anyway") lets the save through; the audit entry
 *   names the duplicates (`duplicateOf`). Ignored for anyone else. Automation never sends it.
 */
async function duplicateCheck(actor: Actor, next: ParsedInput, current: PostRow | null, opts: { refuseDuplicates?: boolean; allowDuplicate?: boolean }): Promise<{ warnings: string[]; overridden: string[] }> {
  const none = { warnings: [], overridden: [] };
  const live = isLiveStatus(next.status);
  const stayingLive = current !== null && live && isLiveStatus(current.status);
  const changed = stayingLive ? changedDuplicateFields(current, next) : null;
  if (changed && !changed.length) return none;
  if (current && !live && next.status !== "draft" && next.status !== "review") return none;
  const all = await findDuplicatePosts(await getDb(), next, current?.id);
  const found = changed ? onlyFields(all, changed) : all;
  if (!found.length) return none;
  const refuse = live || (!current && opts.refuseDuplicates === true);
  if (!refuse) return { warnings: duplicateIssues(found), overridden: [] };
  if (opts.allowDuplicate && actor.role === "admin") return { warnings: [], overridden: found.map((d) => d.path) };
  throw new DuplicatePostError(found);
}

async function authorSlugFor(userId: string): Promise<string> {
  const db = await getDb();
  const [p] = await db.select({ slug: schema.authorProfile.slug }).from(schema.authorProfile).where(eq(schema.authorProfile.userId, userId));
  if (!p) throw new PostError("Your account has no author profile yet. Ask an admin to create one.", 403);
  return p.slug;
}

/** Problems that block even a draft: the URL and dangerous links. Everything else only blocks publishing. */
const BLOCKS_DRAFTS = /^slug|uses a scheme that is not allowed/;

/**
 * Validate with the exact schema the public site reads with, plus database-level checks.
 * With `incompleteDrafts` (the admin editor), drafts are saved even when incomplete, like WordPress: their
 * problems come back as `warnings` and are enforced at review, scheduling or publishing. The API stays strict.
 */
async function validate(input: ParsedInput, authorId: string, selfId?: string, incompleteDrafts = false) {
  const author = await authorSlugFor(authorId);
  // `collection`, `body` and `cornerstone` are stored on the row but are not frontmatter fields (the schema is strict).
  const { collection: _collection, body: _body, cornerstone: _cornerstone, ...frontmatter } = input;
  void _collection;
  void _body;
  void _cornerstone;
  delete (frontmatter as { focusKeyphrase?: unknown }).focusKeyphrase; // D-134: editorial, not frontmatter
  const result = collectionSchema(input.collection).safeParse({
    ...frontmatter,
    author,
    publishedAt: input.publishedAt ?? undefined,
    updatedAt: input.updatedAt ?? undefined,
    canonicalUrl: input.canonicalUrl || undefined,
    featuredImage: input.featuredImage ?? undefined,
    sponsor: input.sponsor || undefined,
    seoTitle: input.seoTitle?.trim() || undefined,
    seoDescription: input.seoDescription?.trim() || undefined,
    socialTitle: input.socialTitle?.trim() || undefined,
    socialDescription: input.socialDescription?.trim() || undefined,
    socialImage: input.socialImage ?? undefined,
    previewPercent: input.previewPercent ?? undefined,
    customJsonLd: input.customJsonLd?.trim() || undefined,
  });
  const issues = result.success ? [] : result.error.issues.map((i) => `${i.path.join(".") || "post"}: ${i.message}`);
  // D-130: allowed types, size, never the page's own node ids. Like any issue: a "to fix" note on a draft, blocks publishing.
  if (input.customJsonLd?.trim()) {
    const site = (process.env.SITE_URL ?? "https://jithendar.com").replace(/\/+$/, "");
    const pageUrl = data(input).ownUrl;
    const custom = parseCustomJsonLd(input.customJsonLd, pageNodeIds({ pageUrl, canonical: input.canonicalUrl || pageUrl, siteUrl: site, authorUrl: `${site}/authors/${author}` }));
    if (!custom.ok) issues.push(`customJsonLd: ${custom.error}`);
  }
  if (!(await getCategoryMap()).has(input.category)) issues.push(`category: "${input.category}" does not exist`);

  for (const ref of imageRefs(input.body)) {
    if (!ref.alt?.trim()) issues.push(`body: image ${ref.src} needs alt text`);
    if (/^(https?:)?\/\//i.test(ref.src)) issues.push(`body: remote image ${ref.src} is not allowed; upload it to Media`);
    else if (!(await resolveImage(ref.src))) issues.push(`body: image ${ref.src} not found`);
  }
  if (input.featuredImage && !(await resolveImage(input.featuredImage.src))) issues.push(`featuredImage: ${input.featuredImage.src} not found`);
  if (input.socialImage && !(await resolveImage(input.socialImage.src))) issues.push(`socialImage: ${input.socialImage.src} not found`);
  if (input.canonicalUrl && data(input).ownUrl === input.canonicalUrl) issues.push("canonicalUrl: leave empty when it is this post's own URL");
  for (const link of unsafeLinks(input.body)) issues.push(`body: link "${link}" uses a scheme that is not allowed`);

  // On a published post, a related post that is gone (deleted, or renamed) but was already on it is dropped with a note
  // instead of blocking every later edit (and every review-queue publish). A new reference to a post that does not
  // exist is still refused (typos, invented slugs), and so is one a draft saved before it was published.
  const notes: string[] = [];
  if (input.related.length > 0) {
    const db = await getDb();
    const rows = await db.select({ collection: schema.post.collection, slug: schema.post.slug, id: schema.post.id, related: schema.post.related, status: schema.post.status }).from(schema.post);
    const known = new Set(rows.filter((r) => r.id !== selfId).map((r) => `${r.collection}/${r.slug}`));
    // Posts still waiting in content/ (not imported yet, see Admin → Posts) are valid targets too; readers only
    // ever see related posts that are published.
    if (input.related.some((ref) => !known.has(ref))) {
      try {
        const { contentRoot, loadContent } = await import("./content/load");
        for (const a of loadContent(contentRoot()).articles) known.add(`${a.collection}/${a.slug}`);
      } catch {
        /* bundled content unavailable: only database posts count */
      }
    }
    const self = selfId ? rows.find((r) => r.id === selfId) : undefined;
    const stored = new Set(self?.status === "published" ? self.related : []);
    const gone: string[] = [];
    for (const ref of input.related) {
      if (self && ref === `${self.collection}/${self.slug}`) issues.push("related: a post cannot be related to itself");
      else if (!known.has(ref) && stored.has(ref)) gone.push(ref);
      else if (!known.has(ref)) issues.push(`related: "${ref}" does not exist (check the spelling, or remove it under Related posts)`);
    }
    if (gone.length > 0) {
      input.related = input.related.filter((ref) => !gone.includes(ref));
      if (result.success) (result.data as { related?: string[] }).related = input.related;
      for (const ref of gone) notes.push(`related: "${ref}" no longer exists and was removed from Related posts`);
    }
  }
  const draft = incompleteDrafts && input.status === "draft";
  const blocking = draft ? issues.filter((i) => BLOCKS_DRAFTS.test(i)) : issues;
  if (blocking.length > 0) throw new PostError(draft ? "This draft cannot be saved." : "The post is not valid.", 400, blocking);
  if (result.success) return { data: result.data, warnings: [...issues, ...notes] };
  // An incomplete draft: store what the author typed (the public site never reads drafts).
  const partial = { ...input, author, canonicalUrl: input.canonicalUrl || undefined, featuredImage: input.featuredImage ?? undefined, sponsor: input.sponsor || undefined, socialImage: input.socialImage ?? undefined };
  return { data: partial as unknown as NonNullable<typeof result.data>, warnings: [...issues, ...notes] };
}

/** A saved post, plus what still has to be fixed before it can be published (drafts only). */
/**
 * `queued` (D-192): a calendar post the person asked to publish or schedule waits only for something that clears on its
 * own (images, checks, its time): the save kept its status, the request is recorded and the publish tick carries it out.
 */
export type QueuedPublish = { message: string; reasons: string[] };
export type SavedPost = PostRow & { warnings?: string[]; queued?: QueuedPublish };

function toRow(input: ParsedInput, data: Awaited<ReturnType<typeof validate>>["data"]) {
  return {
    collection: input.collection,
    slug: data.slug,
    title: data.title,
    description: data.description,
    body: input.body,
    category: data.category,
    tags: data.tags,
    contentType: data.contentType,
    status: data.status,
    publishedAt: data.publishedAt ? new Date(data.publishedAt) : null,
    updatedAt: data.updatedAt ? new Date(data.updatedAt) : null,
    canonicalUrl: data.canonicalUrl ?? null,
    featuredImage: data.featuredImage ?? null,
    sources: data.sources,
    corrections: data.corrections,
    sponsored: data.sponsored,
    sponsor: data.sponsor ?? null,
    related: data.related,
    seoTitle: data.seoTitle ?? null,
    seoDescription: data.seoDescription ?? null,
    focusKeyphrase: input.focusKeyphrase?.trim() || null,
    socialTitle: data.socialTitle ?? null,
    socialDescription: data.socialDescription ?? null,
    socialImage: data.socialImage ?? null,
    noindex: data.noindex,
    membersOnly: data.membersOnly,
    previewPercent: data.previewPercent ?? null,
    cornerstone: input.cornerstone,
    customJsonLd: input.customJsonLd?.trim() || null,
    savedAt: new Date(),
  };
}

function data(input: { collection: string; slug: string }) {
  return { ownUrl: `${(process.env.SITE_URL ?? "https://jithendar.com").replace(/\/+$/, "")}/${input.collection}/${input.slug}` };
}

/** Markdown links/images whose URL scheme could run script or leave the web (javascript:, data:, vbscript:, …). */
export function unsafeLinks(markdown: string): string[] {
  const found: string[] = [];
  for (const m of markdown.matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
    const url = m[1]!;
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
    if (scheme && !["http", "https", "mailto"].includes(scheme)) found.push(url.slice(0, 60));
  }
  return found;
}

/** Public URL of a post if readers can currently see it (used to notify search engines of changes). */
function visiblePath(row: PostRow, now = Date.now()): string | null {
  const live = row.status === "published" && row.publishedAt && row.publishedAt.getTime() <= now && !row.deletedAt;
  return live ? `/${row.collection}/${row.slug}` : null;
}

/**
 * Whether a post's row can reach public pages, now or later: published (also with a future date) or scheduled, and in
 * a preview deployment the items in review (lib/content getPublishedContent). Drafts, review items and archived posts
 * never do, so saving them leaves the content and page caches alone.
 */
export function readerRelevant(row: PostRow | null): boolean {
  if (!row) return false;
  return row.status === "published" || row.status === "scheduled" || (row.status === "review" && isContentPreview());
}

/** Fields readers or search engines can see. A save that changes none of them is not worth a search-engine ping. */
const VISIBLE_FIELDS = ["collection", "slug", "title", "description", "body", "category", "tags", "contentType", "status", "publishedAt", "updatedAt", "canonicalUrl", "featuredImage", "sources", "corrections", "sponsored", "sponsor", "related", "seoTitle", "seoDescription", "socialTitle", "socialDescription", "socialImage", "noindex", "membersOnly", "previewPercent", "customJsonLd", "deletedAt"] as const;
export function visibleChange(before: PostRow, after: PostRow): boolean {
  return VISIBLE_FIELDS.some((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null));
}

/**
 * After a committed change: refresh caches everywhere, queue the Hybrid RAG sync and tell IndexNow engines — only
 * when something visible changed, and not when the caller submits itself after verifying the live page (SEO drafts).
 * Never throws.
 */
async function afterChange(before: PostRow | null, after: PostRow | null, opts: { notifySearchEngines?: boolean } = {}) {
  // Only a change readers can be shown clears the content and page caches (every replica re-renders the whole site
  // after a clear, lib/warm.ts). Draft saves by people and by the agents, many an hour, used to clear them every time.
  if (readerRelevant(before) || readerRelevant(after)) invalidateContent();
  const visible = !(before && after && !visibleChange(before, after));
  // Cloudflare's copies of the post and the pages that list it (lib/cdn-purge.ts): when readers could see it before
  // or can now. In the background; a save never waits for Cloudflare. A pin (D-128) only reorders listings: it purges
  // them too, but pings no search engine and syncs nothing to moks-rag.
  const live = [before, after].filter((r): r is PostRow => r !== null && visiblePath(r) !== null);
  const pinMoved = before !== null && after !== null && pinChanged(before, after);
  // D-187: the first time a blog or news post goes live, its newsletter campaign and browser notification are queued.
  await (await import("./follow/announce")).queueAnnouncement(before, after);
  if ((visible || pinMoved) && live.length) queueCdnPurge({ posts: live.map((r) => ({ collection: r.collection, slug: r.slug, category: r.category, tags: r.tags, authorId: r.authorId })) });
  // moks-rag (lib/rag/sync.ts): both addresses when it was or is now in the collection; the job, in the background,
  // indexes what readers see there or removes it. Draft saves queue nothing.
  if (visible && [before, after].some((r) => r !== null && syncable(r))) await queueRagSync([before, after].filter((r): r is PostRow => r !== null));
  if (opts.notifySearchEngines === false) return;
  if (!visible) return;
  const paths = [before && visiblePath(before), after && visiblePath(after)].filter((p): p is string => Boolean(p));
  if (paths.length) await queueIndexNow(paths).catch((err) => log.warn("IndexNow queueing failed", { err }));
}

/** Admins manage every post; authors create, edit, publish and delete their own. */
function canTouch(actor: Actor, row: PostRow) {
  return actor.role === "admin" || (actor.role === "author" && row.authorId === actor.id);
}

/**
 * A transaction, typed as the `Db` the shared helpers take. A post row, its redirect, its revision and its
 * audit entry are written through it, so they are committed together or not at all.
 */
const within = (tx: unknown) => tx as Db;

function uniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export async function getPostRow(actor: Actor, id: string): Promise<PostRow> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new PostError("Post not found.", 404);
  const db = await getDb();
  const [row] = await db.select().from(schema.post).where(eq(schema.post.id, id));
  if (!row || !canTouch(actor, row)) throw new PostError("Post not found.", 404);
  return row;
}

export async function listPosts(actor: Actor, filter: { status?: string; collection?: Collection; q?: string; limit?: number; offset?: number } = {}) {
  if (actor.role === "user") throw new PostError("Not allowed.", 403);
  const db = await getDb();
  const q = filter.q?.trim().slice(0, 100);
  const where = and(
    actor.role === "author" ? eq(schema.post.authorId, actor.id) : undefined,
    // "trash" lists deleted posts; every other view hides them.
    filter.status === "trash" ? isNotNull(schema.post.deletedAt) : isNull(schema.post.deletedAt),
    filter.status && filter.status !== "trash" ? eq(schema.post.status, filter.status) : undefined,
    filter.collection ? eq(schema.post.collection, filter.collection) : undefined,
    q ? or(ilike(schema.post.title, `%${q.replace(/[%_\\]/g, "\\$&")}%`), ilike(schema.post.slug, `%${q.replace(/[%_\\]/g, "\\$&")}%`)) : undefined,
    // D-199: an article pushed from Git is listed once it is ready for review (lib/editorial/git-import.ts).
    filter.status === "trash" ? undefined : notPreparingFromGit(),
  );
  return db
    .select()
    .from(schema.post)
    .where(where)
    .orderBy(desc(schema.post.savedAt))
    .limit(Math.min(filter.limit ?? 50, 200))
    .offset(filter.offset ?? 0);
}

/**
 * `authorId`: an admin creating a post in another author's name (a content import, lib/content-export/import.ts).
 * `allowDuplicate`: an admin's deliberate "Publish this copy anyway" past the duplicate check (duplicateCheck).
 * `refuseDuplicates`: a new draft that repeats a live post is refused, not saved with a warning (the API, file pushes).
 */
export async function createPost(actor: Actor, raw: unknown, opts: { incompleteDrafts?: boolean; authorId?: string; allowDuplicate?: boolean; refuseDuplicates?: boolean } = {}): Promise<SavedPost> {
  if (actor.role === "user") throw new PostError("Not allowed.", 403);
  if (opts.authorId && opts.authorId !== actor.id && actor.role !== "admin") throw new PostError("Only admins can create a post in another author's name.", 403);
  const authorId = opts.authorId ?? actor.id;
  const input = postInput.parse(raw);
  const pin = pinColumns(actor, raw, null);
  const { data, warnings: checked } = await validate(input, authorId, undefined, opts.incompleteDrafts);
  const dup = await duplicateCheck(actor, input, null, opts);
  const warnings = [...checked, ...dup.warnings];
  const db = await getDb();
  let row: PostRow;
  try {
    row = await db.transaction(async (tx) => {
      const [created] = await tx.insert(schema.post).values({ ...toRow(input, data), ...pin, authorId }).returning();
      await recordRevision(within(tx), "post", created!.id, created!.version, "create", snapshot(created!), actor.id);
      await audit(actor, "post.create", created!.id, { slug: created!.slug, status: created!.status, ...(dup.overridden.length ? { duplicateOf: dup.overridden } : {}) }, { db: within(tx) });
      return created!;
    });
  } catch (error) {
    if (uniqueViolation(error)) throw new PostError(`A ${input.collection} post with slug "${data.slug}" already exists.`, 409);
    throw error;
  }
  await afterChange(null, row);
  return Object.assign(row, { warnings });
}

export class ConflictError extends PostError {
  constructor(readonly current: { version: number; savedAt: string }) {
    super("Someone saved a newer version of this post (in another tab or by another editor). Load it, or overwrite it with yours.", 409);
  }
}

/** Committed state without the concurrency counter (what a revision stores). */
const snapshot = (row: PostRow) => {
  const { version: _v, ...rest } = row;
  void _v;
  return rest;
};

/**
 * Partial update: fields not supplied keep their current values. With `baseVersion`, the save only
 * succeeds if nobody committed since the editor loaded that version (optimistic concurrency).
 */
export async function updatePost(
  actor: Actor,
  id: string,
  patch: unknown,
  opts: { baseVersion?: number; reason?: string; incompleteDrafts?: boolean; notifySearchEngines?: boolean; allowDuplicate?: boolean; approvalSource?: ApprovalSource; requestTextHash?: string | null; inTransaction?: (tx: Db, row: PostRow) => Promise<void> } = {},
): Promise<SavedPost> {
  const current = await getPostRow(actor, id);
  if (current.deletedAt) throw new PostError("This post is in the trash. Restore it first.", 409);
  if (opts.baseVersion !== undefined && opts.baseVersion !== current.version) throw new ConflictError({ version: current.version, savedAt: current.savedAt.toISOString() });
  const pin = pinColumns(actor, patch, current);
  const iso = (d: Date | null) => (d ? toIsoOffset(d) : null);
  const merged = postInput.parse({
    ...current,
    publishedAt: iso(current.publishedAt),
    updatedAt: iso(current.updatedAt),
    ...(typeof patch === "object" && patch ? patch : {}),
  });
  const { data, warnings: checked } = await validate(merged, current.authorId, id, opts.incompleteDrafts);
  const dup = await duplicateCheck(actor, merged, current, opts);
  const warnings = [...checked, ...dup.warnings];
  // A calendar post going live passes the publication requirements first (D-181, lib/editorial/publication.ts).
  const calendarGate = goingLive(current.status, merged.status)
    ? await (await import("./editorial/publication")).calendarPublishGate(actor, id, { status: merged.status, publishedAt: merged.publishedAt ?? null, body: merged.body, hasCover: Boolean(merged.featuredImage) }, { approvalSource: opts.approvalSource, requestTextHash: opts.requestTextHash })
    : null;
  const db = await getDb();
  let row: PostRow | undefined;
  try {
    // One transaction: a failure after the row was written (the redirect, the revision, the audit entry) used to
    // leave a new version with no history, which the editor then reported as someone else's newer save.
    row = await db.transaction(async (tx) => {
      // D-192: a queued publish saves the edits and keeps the status the post had; the request goes live later.
      const values = { ...toRow(merged, data), ...pin, version: current.version + 1 };
      if (calendarGate?.queued) Object.assign(values, { status: current.status, publishedAt: current.publishedAt });
      const [updated] = await tx
        .update(schema.post)
        .set(values)
        .where(and(eq(schema.post.id, id), eq(schema.post.version, current.version)))
        .returning();
      if (!updated) return undefined;
      const oldPath = `/${current.collection}/${current.slug}`;
      const newPath = `/${updated.collection}/${updated.slug}`;
      if (oldPath !== newPath) {
        await recordRedirect(oldPath, newPath, within(tx));
        // Posts that name it as related follow the new path (a stale one would block their every edit).
        const [from, to] = [oldPath.slice(1), newPath.slice(1)];
        await tx.execute(sql`update post set related = array_replace(related, ${from}, ${to}) where ${from} = any(related)`);
      }
      await recordRevision(within(tx), "post", id, updated.version, calendarGate?.queued ? "save" : (opts.reason ?? (updated.status === "published" ? "update" : "save")), snapshot(updated), actor.id);
      await clearAutosave(actor, "post", id, within(tx));
      const pinNote = pinChanged(current, updated) ? { pin: updated.pinnedAt ? (updated.pinnedUntil ? `until ${updated.pinnedUntil.toISOString()}` : "pinned") : "unpinned" } : {};
      await audit(actor, "post.update", id, { slug: updated.slug, status: updated.status, version: updated.version, ...pinNote, ...(dup.overridden.length ? { duplicateOf: dup.overridden } : {}) }, { db: within(tx) });
      if (calendarGate) await calendarGate.check(within(tx), updated);
      // D-354: a caller's governance record commits with the change, or neither does.
      if (opts.inTransaction) await opts.inTransaction(within(tx), updated);
      return updated;
    });
  } catch (error) {
    if (uniqueViolation(error)) throw new PostError(`A ${merged.collection} post with slug "${data.slug}" already exists.`, 409);
    throw error;
  }
  if (!row) {
    const [latest] = await db.select().from(schema.post).where(eq(schema.post.id, id));
    throw new ConflictError({ version: latest?.version ?? current.version, savedAt: (latest?.savedAt ?? current.savedAt).toISOString() });
  }
  await afterChange(current, row, { notifySearchEngines: opts.notifySearchEngines });
  if (row.title !== current.title) await followPostTitle(id, row.title, opts.reason === "ai-draft");
  if (calendarGate) await calendarGate.after(row).catch((err) => log.warn("calendar not updated after a save that took it live", { operation: "editorial_publish", err }));
  // D-295 (KAN-128): taken off the site in the editor → its calendar item goes back to Validated.
  if (current.status === "published" && !isLiveStatus(row.status))
    await (await import("./editorial/publication")).afterPostUnpublished(id, actor).catch((err) => log.warn("calendar not updated after a save that unpublished it", { operation: "editorial_unpublish", err }));
  return Object.assign(row, { warnings, ...(calendarGate?.queued ? { queued: calendarGate.queued } : {}) });
}

/**
 * D-280 (KAN-118): the calendar item of a post takes the post's title whenever it changes, so Calendar (and Topics,
 * which shows the item's title) never disagree with the post. A title a person set (not the crew's draft, `byCrew`)
 * becomes the item's fixed title: a later draft keeps it. Never fails the save.
 */
async function followPostTitle(postId: string, title: string, byCrew: boolean): Promise<void> {
  try {
    const db = await getDb();
    await db.execute(sql`
      update seo_editorial_calendar set title = ${title}, updated_at = now()
        ${byCrew ? sql`` : sql`, brief = coalesce(brief, '{}'::jsonb) || '{"titleFixed": true}'::jsonb`}
      where post_id = ${postId} and status <> 'dropped' and title <> ${title}`);
  } catch (err) {
    log.warn("calendar title not updated after a post title change", { operation: "calendar_title_sync", err });
  }
}

/** A save that takes a post live: to scheduled or published from a status readers do not see, or scheduled → published. */
function goingLive(from: string, to: string): boolean {
  return isLiveStatus(to) && (!isLiveStatus(from) || (from === "scheduled" && to === "published"));
}

/**
 * Publish now, or schedule when the publication time is in the future. Keeps the original
 * publication date of a post that was published before (e.g. imported or republished).
 */
export async function publishPost(actor: Actor, id: string, patch: Record<string, unknown>, opts: { baseVersion?: number; allowDuplicate?: boolean; approvalSource?: ApprovalSource; requestTextHash?: string | null } = {}, now = new Date()) {
  const current = await getPostRow(actor, id);
  const when = typeof patch.publishedAt === "string" && patch.publishedAt ? new Date(patch.publishedAt) : (current.publishedAt ?? now);
  const scheduled = when.getTime() > now.getTime() + 30_000;
  return updatePost(actor, id, { ...patch, status: scheduled ? "scheduled" : "published", publishedAt: toIsoOffset(when) }, { ...opts, reason: scheduled ? "schedule" : "publish" });
}

/**
 * A new post that is published (or scheduled, with a future date) from its first save. One write, checked as
 * strictly as publishing: when the post is not ready, nothing is stored. Saving a draft first and publishing it
 * second left that draft behind on a failed check, holding the slug the next attempt needed.
 */
export async function createPublishedPost(actor: Actor, raw: Record<string, unknown>, now = new Date(), opts: { allowDuplicate?: boolean } = {}): Promise<SavedPost> {
  const when = typeof raw.publishedAt === "string" && raw.publishedAt ? new Date(raw.publishedAt) : now;
  const scheduled = when.getTime() > now.getTime() + 30_000;
  return createPost(actor, { ...raw, status: scheduled ? "scheduled" : "published", publishedAt: toIsoOffset(when) }, opts);
}

/**
 * What would stop this post from being published as it is now: the same checks as publishing (schema, category,
 * images, links…, and a live post with the same title or meta description), without saving anything. [] when it is
 * ready. Used by the editorial automation (D-148) before it schedules a post and again just before it publishes one:
 * a duplicate holds the post (validation_failed, its note names the other post's address). Automation has no
 * override; a person decides.
 */
export async function publishIssues(id: string, now = new Date()): Promise<string[]> {
  const db = await getDb();
  const [current] = await db.select().from(schema.post).where(eq(schema.post.id, id));
  if (!current || current.deletedAt) return ["The post does not exist or is in the trash."];
  const iso = (d: Date | null) => (d ? toIsoOffset(d) : null);
  const parsed = postInput.safeParse({ ...current, publishedAt: iso(current.publishedAt) ?? toIsoOffset(now), updatedAt: iso(current.updatedAt), status: "published" });
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".") || "post"}: ${i.message}`);
  const issues: string[] = [];
  try {
    await validate(parsed.data, current.authorId, id, false);
  } catch (e) {
    if (!(e instanceof PostError)) throw e;
    issues.push(...(e.issues.length ? e.issues : [e.message]));
  }
  issues.push(...duplicateIssues(await findDuplicatePosts(db, parsed.data, id)));
  return issues;
}

/**
 * Publish a scheduled post whose time has come: a conditional update (it must still be scheduled, at the version read,
 * so two replicas or a retry never publish it twice), its revision and its audit entry in one transaction, with
 * `inTransaction` (the publication service records its attempt there). If any of it fails the post stays scheduled.
 * Undefined when the post changed or was published meanwhile. The caller runs afterPostChange.
 */
export async function publishScheduledPost(
  before: PostRow,
  opts: { auditActor: { id: string | null; label: string }; auditDetail?: Record<string, unknown>; inTransaction?: (tx: Db, row: PostRow) => Promise<void> },
): Promise<PostRow | undefined> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.post)
      .set({ status: "published", version: before.version + 1, savedAt: new Date() })
      .where(and(eq(schema.post.id, before.id), eq(schema.post.status, "scheduled"), eq(schema.post.version, before.version)))
      .returning();
    if (!updated) return undefined;
    await recordRevision(within(tx), "post", updated.id, updated.version, "scheduled-publish", snapshot(updated), null);
    await audit(opts.auditActor, "post.publish.scheduled", updated.id, { slug: updated.slug, publishedAt: updated.publishedAt?.toISOString(), ...(opts.auditDetail ?? {}) }, { db: within(tx) });
    if (opts.inTransaction) await opts.inTransaction(within(tx), updated);
    return updated;
  });
}

/** What follows a change readers can see (caches, Cloudflare, moks-rag, IndexNow), for the publication service. */
export const afterPostChange = (before: PostRow | null, after: PostRow | null) => afterChange(before, after);

/**
 * Server-side scheduler (lib/scheduler.ts): publish every scheduled post whose time has come. Idempotent. One post's
 * failure never holds the others back. Calendar posts go through the publication service (D-181,
 * lib/editorial/publication.ts): the eligibility check, then publish_flow or the web app's own steps; their calendar
 * items follow at once.
 */
export async function publishDuePosts(now = new Date()): Promise<string[]> {
  const db = await getDb();
  const due = await db
    .select()
    .from(schema.post)
    .where(and(eq(schema.post.status, "scheduled"), isNull(schema.post.deletedAt), sql`${schema.post.publishedAt} <= ${now.toISOString()}`));
  if (!due.length) return [];
  const calendar = await (await import("./editorial/publishing")).dueCalendarItems(due.map((p) => p.id));
  const publication = calendar.size ? await import("./editorial/publication") : null;
  const published: string[] = [];
  for (const before of due) {
    const item = calendar.get(before.id);
    if (item && publication) {
      try {
        if ((await publication.publishDue(item, before, now)).published) published.push(before.id);
      } catch (error) {
        log.warn("calendar post not published", { operation: "editorial_publish", outcome: "failed", err: error });
      }
      continue;
    }
    let row: PostRow | undefined;
    try {
      row = await publishScheduledPost(before, { auditActor: { id: null, label: "scheduler" } });
    } catch (error) {
      log.warn("scheduled post not published", { operation: "scheduled_publish", outcome: "failed", err: error });
      continue;
    }
    if (!row) continue;
    // Live from here on: what follows (caches, search engines) never counts as a failed publish.
    published.push(row.id);
    await afterChange(before, row).catch((err) => log.warn("after-publish work failed", { operation: "scheduled_publish", err }));
  }
  return published;
}

/**
 * Move to the trash: hidden from readers and lists, restorable. Its calendar item and topic go with it (D-220), in the
 * same transaction (KAN-188 finding 6): a failure leaves all three as they were, so trying again works. A post already in
 * the trash still takes along an item or topic that an earlier, half-done move (before this fix) left behind.
 */
export async function trashPost(actor: Actor, id: string): Promise<void> {
  const row = await getPostRow(actor, id);
  const trash = await import("./editorial/trash");
  const rules = await trash.trashRules();
  const db = await getDb();
  const { after, calendarIds } = await db.transaction(async (tx) => {
    let after: PostRow | undefined;
    if (!row.deletedAt) {
      [after] = await tx.update(schema.post).set({ deletedAt: new Date(), version: row.version + 1 }).where(and(eq(schema.post.id, id), isNull(schema.post.deletedAt))).returning();
      if (after) await audit(actor, "post.trash", id, { slug: row.slug }, { db: within(tx) });
    }
    return { after, calendarIds: await trash.afterPostTrashed(id, actor, within(tx), rules) };
  });
  await trash.afterPostTrashCommitted("trash", id, calendarIds, actor);
  if (after) await afterChange(row, after);
}

/** Back from the trash, with its calendar item and topic, in one transaction (D-220; KAN-188 finding 6, as trashPost). */
export async function restorePost(actor: Actor, id: string): Promise<void> {
  const row = await getPostRow(actor, id);
  const trash = await import("./editorial/trash");
  const db = await getDb();
  const { after, calendarIds } = await db.transaction(async (tx) => {
    let after: PostRow | undefined;
    if (row.deletedAt) {
      [after] = await tx.update(schema.post).set({ deletedAt: null, version: row.version + 1 }).where(and(eq(schema.post.id, id), isNotNull(schema.post.deletedAt))).returning();
      if (after) await audit(actor, "post.restore", id, { slug: row.slug }, { db: within(tx) });
    }
    return { after, calendarIds: await trash.afterPostRestored(id, actor, within(tx)) };
  });
  await trash.afterPostTrashCommitted("restore", id, calendarIds, actor);
  if (after) await afterChange(null, after);
}

/**
 * Permanent deletion: only from the trash (revisions are kept for the audit trail). The post, its calendar item and
 * topic, and the links from other posts go in one transaction (KAN-188 finding 6).
 */
export async function deletePostPermanently(actor: Actor, id: string): Promise<void> {
  const row = await getPostRow(actor, id);
  if (!row.deletedAt) throw new PostError("Move the post to the trash first.", 409);
  const trash = await import("./editorial/trash");
  const rules = await trash.trashRules();
  const db = await getDb();
  const calendarIds = await db.transaction(async (tx) => {
    const ids = await trash.beforePostDeletedForever(id, actor, within(tx), rules); // its calendar item and topic are deleted too (D-220)
    await tx.delete(schema.post).where(eq(schema.post.id, id));
    // Other posts must not keep naming it: every later edit of theirs would be refused.
    const ref = `${row.collection}/${row.slug}`;
    await tx.execute(sql`update post set related = array_remove(related, ${ref}) where ${ref} = any(related)`);
    await audit(actor, "post.delete", id, { slug: row.slug }, { db: within(tx) });
    return ids;
  });
  await trash.afterPostTrashCommitted("delete", id, calendarIds, actor);
  invalidateContent();
  // Removed from moks-rag when it was trashed; once more in case that sync never got through.
  await queueRagSync([row]);
}

/** A new draft copy with a unique slug; never published, no dates. */
export async function duplicatePost(actor: Actor, id: string): Promise<PostRow> {
  const src = await getPostRow(actor, id);
  const db = await getDb();
  const taken = new Set((await db.select({ slug: schema.post.slug }).from(schema.post).where(eq(schema.post.collection, src.collection))).map((r) => r.slug));
  const base = `${src.slug.slice(0, 70)}-copy`;
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const title = src.title.length <= 103 ? `${src.title} (copy)` : src.title;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.post)
      .values({ ...snapshot(src), id: undefined, slug, title, status: "draft", publishedAt: null, updatedAt: null, deletedAt: null, authorId: actor.id, createdAt: new Date(), savedAt: new Date(), corrections: [], pinnedAt: null, pinnedUntil: null })
      .returning();
    await recordRevision(within(tx), "post", row!.id, row!.version, "duplicate", snapshot(row!), actor.id);
    await audit(actor, "post.duplicate", row!.id, { from: id, slug }, { db: within(tx) });
    return row!;
  });
}

export async function postCounts() {
  const db = await getDb();
  const rows = await db
    .select({ status: sql<string>`case when ${schema.post.deletedAt} is not null then 'trash' else ${schema.post.status} end`, n: sql<number>`count(*)::int` })
    .from(schema.post)
    .where(or(isNotNull(schema.post.deletedAt), notPreparingFromGit()))
    .groupBy(sql`1`);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)])) as Record<string, number>;
}
