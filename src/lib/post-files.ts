import { and, eq, sql } from "drizzle-orm";
import { collections, type Collection } from "@/config/taxonomy";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { articleRow } from "./content/import";
import { splitFrontmatter } from "./content/frontmatter";
import { collectionSchema } from "./content/schema";
import { movedPost } from "./post-duplicates";
import type { Actor, PostRow } from "./posts";
import { createPost, PostError, updatePost } from "./posts";

/**
 * A post from its MDX file (frontmatter + body), sent as it is in the site's repository:
 * PUT /api/v1/posts/by-path/<collection>/<slug>. The server parses and validates the file, so a site's CI needs
 * nothing but an HTTP client: no checkout of the CMS, no Node, no YAML parser.
 *
 * The rules are those of scripts/push-post.ts:
 * - a new slug becomes a **draft**, whatever the file's `status` and `publishedAt` say; the byline is the key's owner;
 * - a post that is still a draft or in review is updated from the file (the earlier version stays in Revisions);
 * - a published, scheduled or archived post is left alone, unless `updateLive` is asked for by a key that may publish:
 *   then its content changes, never its status or publication date (D-200: refused while the text still has an owner
 *   blank such as `[YOUR NUMBER]` or `[ASK JITHENDAR: …]`, so a blank never reaches readers);
 * - a file without `featuredImage` keeps the post's cover (D-200): a cover set in the admin is not cleared by a push;
 * - `createOnly` never changes an existing post (D-369: a draft of it with no calendar item gets a parked Git item);
 * - a published post the file is pushed for, changed (also with `updateLive`) or not, is recorded as a Git article at
 *   "Published" (D-373, D-437);
 * - a file that matches its draft writes nothing (D-371: a draft with no calendar item still gets a parked Git item);
 * - a new slug is refused (409) when its address redirects to a post (the post was moved in the admin) or when a live
 *   post already has the file's title or meta description (lib/post-duplicates.ts): the existing post is the one to
 *   update.
 * Nothing is ever published from a file.
 *
 * D-199 (KAN-45): a new article also enters the editorial calendar with source `git` (lib/editorial/git-import.ts): it
 * gets its images and its checks there, and its post is listed in Posts only once it is ready for review. `calendar`
 * in the answer says where it is. A Git article pushed again while it is still a draft keeps its cover when the file has
 * none, gets the images made for it back and is checked again. D-366: a draft with no calendar item at all (made by the
 * content sync, or pushed before D-199), or whose Git item is still waiting with nothing prepared, enters the calendar
 * on such a push like a new article. A draft that belongs to another calendar item (a crew draft) is only updated.
 */
export type PushAction = "created" | "updated" | "unchanged" | "exists" | "skipped";
export type PushOutcome = { action: PushAction; id: string; status: string; url: string; admin: string; reason?: string; warnings?: string[]; calendar?: { id: string; state: string; admin: string } };

const calendarOf = (id: string, state: string) => ({ id, state, admin: `/admin/calendar?open=c:${id}` });

/** Whether a post belongs to a calendar item that is not dropped (any source). */
async function inCalendar(db: Db, postId: string): Promise<boolean> {
  const [r] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar where post_id = ${postId} and status <> 'dropped'`));
  return Number(r?.n ?? 0) > 0;
}

const EDITABLE = new Set(["draft", "review"]);

/**
 * A blank the author still has to fill, as drafts and reviews leave them: `[YOUR NUMBER]`, `[YOUR DETAIL: …]`,
 * `[ASK JITHENDAR: …]`. Capitals only, so a Markdown link such as `[your repo](…)` is not one. Text in HTML comments
 * (a `<Todo>` note becomes one) is not shown to readers and is not checked.
 */
const OWNER_BLANK = /\[(?:YOUR|ASK)\b[^\]\n]*\]/g;

/** The owner blanks readers would see in these fields, as "field: [blank]". */
export function ownerBlanks(fields: { title?: string; description?: string; body?: string; seoTitle?: string; seoDescription?: string }): string[] {
  const found: string[] = [];
  for (const key of ["title", "description", "seoTitle", "seoDescription", "body"] as const) {
    const text = (fields[key] ?? "").replace(/<!--[\s\S]*?-->/g, "");
    for (const blank of text.match(OWNER_BLANK) ?? []) found.push(`${key}: ${blank.length > 80 ? `${blank.slice(0, 77)}…]` : blank}`);
  }
  return found;
}
/** A file is a few hundred kilobytes at most: the body alone may hold 200,000 characters. */
export const POST_FILE_MAX_BYTES = 1024 * 1024;

export function isCollection(value: string): value is Collection {
  return (collections as readonly string[]).includes(value);
}

/**
 * Everything the editor stores that a file sets: not the status, the publication date or the author. The SEO title
 * and meta description are only in it when the file has them, so a file without them keeps the CMS's values.
 */
export function fieldsFromMdx(collection: Collection, slug: string, source: string) {
  let parts: { data: unknown; body: string };
  try {
    parts = splitFrontmatter(source);
  } catch (error) {
    throw new PostError("The file is not valid.", 400, [`frontmatter: ${(error as Error).message}`]);
  }
  const parsed = collectionSchema(collection).safeParse(parts.data);
  if (!parsed.success) throw new PostError("The file is not valid.", 400, parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`));
  const fm = parsed.data;
  if (fm.slug !== slug) throw new PostError("The file is not valid.", 400, [`slug: the file says "${fm.slug}" but it was sent as "${slug}" (the slug is the file name)`]);
  const row = articleRow({ collection, slug, path: `/${collection}/${slug}`, frontmatter: fm, body: parts.body, file: `${collection}/${slug}.mdx` }, "");
  const { authorId: _a, status: _s, publishedAt: _p, updatedAt: _u, ...fields } = row;
  void [_a, _s, _p, _u];
  return { ...fields, updatedAt: fm.updatedAt ?? null };
}

type Fields = ReturnType<typeof fieldsFromMdx>;

/** JSON with sorted keys: jsonb columns come back with their keys in another order than the file had them. */
function stable(value: unknown): string {
  if (value instanceof Date) return String(value.getTime());
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null);
    return `{${entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** True when the post already holds exactly what the file says, so sending it again need not add a revision. */
export function sameAsFile(row: PostRow, fields: Partial<Fields>): boolean {
  const current = row as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(fields)) {
    if (key === "updatedAt") {
      if ((value ? Date.parse(value as string) : null) !== (row.updatedAt ? row.updatedAt.getTime() : null)) return false;
    } else if (stable(current[key]) !== stable(value)) return false;
  }
  return true;
}

/**
 * A parked Git item (D-366) for a draft or post in review made from a file that belongs to no live calendar item; the
 * post itself is never changed. Returns where it is, or a warning when parking failed. A draft with any calendar item
 * (a crew draft, a Git item already) is left as it is.
 */
async function parkFromFile(db: Db, post: PostRow, actor: Actor, reason: "create_push" | "unchanged_push"): Promise<Partial<PushOutcome>> {
  if (await inCalendar(db, post.id)) return {};
  try {
    const { parkGitItem, gitItemOf } = await import("./editorial/git-import");
    if (!(await parkGitItem(post, actor, reason, db))) return {};
    const item = await gitItemOf(post.id, db);
    return item ? { calendar: calendarOf(item.id, item.state) } : {};
  } catch (err) {
    return { warnings: [`Not added to the editorial calendar (${err instanceof Error ? err.message : String(err)}).`] };
  }
}

/**
 * D-373: a published post made from a file in the site's repository is a Git article too. The post is never changed;
 * its calendar item is recorded straight at "Published" (or, when it has one from another source, retagged as Git).
 */
async function recordPublishedFromFile(db: Db, post: PostRow, actor: Actor): Promise<Partial<PushOutcome>> {
  if (post.deletedAt || post.status !== "published") return {};
  try {
    const { recordPublishedGitItem } = await import("./editorial/git-import");
    const id = await recordPublishedGitItem(post, actor, db);
    return id ? { calendar: calendarOf(id, "published") } : {};
  } catch (err) {
    return { warnings: [`Not recorded in the editorial calendar (${err instanceof Error ? err.message : String(err)}).`] };
  }
}

export async function pushPostFile(
  auth: { actor: Actor; canPublish: boolean },
  collection: Collection,
  slug: string,
  source: string,
  opts: { createOnly?: boolean; updateLive?: boolean } = {},
): Promise<PushOutcome> {
  const { actor } = auth;
  if (actor.role !== "admin" && actor.role !== "author") throw new PostError("Not allowed.", 403);
  const fields = fieldsFromMdx(collection, slug, source);
  const url = `/${collection}/${slug}`;
  const outcome = (action: PushAction, row: { id: string; status: string }, extra: Partial<PushOutcome> = {}): PushOutcome => ({ action, id: row.id, status: row.status, url, admin: `/admin/posts/${row.id}`, ...extra });

  const db = await getDb();
  const [current] = await db.select().from(schema.post).where(and(eq(schema.post.collection, collection), eq(schema.post.slug, slug)));
  if (!current) {
    // The post this file was made into was moved in the admin (slug or collection): a new post here would be a second
    // copy of it. A post elsewhere with the same title or meta description is refused by createPost (409).
    const moved = await movedPost(db, url);
    if (moved) throw new PostError(`${url} was moved to ${moved.path}; this file was not made into a new post.`, 409, [`slug: ${url} redirects to ${moved.path} (${moved.status}). Rename the file to match that post, or edit it in Admin → Posts. To use this address for a new post, delete the redirect in Admin → Redirects first.`]);
    // A new draft has no publication date, and `updatedAt` is only valid with one.
    const created = await createPost(actor, { ...fields, updatedAt: null, status: "draft" }, { refuseDuplicates: true });
    const warnings = [...(created.warnings ?? [])];
    let calendar: PushOutcome["calendar"];
    try {
      const [{ enterCalendar }, { pushHasPublishRights }] = await Promise.all([import("./editorial/git-import"), import("./editorial/governance")]);
      const entered = await enterCalendar(created, actor, db, { publishRights: pushHasPublishRights(auth) });
      calendar = calendarOf(entered.calendarId, entered.state);
    } catch (err) {
      // The post is saved; without its calendar item it is a plain draft, as before D-199.
      warnings.push(`Not added to the editorial calendar (${err instanceof Error ? err.message : String(err)}): it is a plain draft in Admin → Posts.`);
    }
    return outcome("created", created, { ...(warnings.length ? { warnings } : {}), ...(calendar ? { calendar } : {}) });
  }
  // An author's key sees only the author's own posts; the slug is taken either way.
  if (actor.role !== "admin" && current.authorId !== actor.id) throw new PostError(`A ${collection} post with slug "${slug}" already exists and belongs to another author.`, 409);
  if (opts.createOnly) {
    const exists = { reason: `${url} is already a post (${current.status}); not changed` };
    // D-369: the file is in the repository, so a draft made from it that has no calendar item at all (pushed before
    // D-199 or made through the API) gets a parked Git item: it shows under Source = GitHub, nothing is spent, and the
    // post itself is not changed. A run of the site's content workflow in "create" mode backfills them this way.
    // D-373: a published post from the file is recorded as a Git article at "Published"; the post is not changed.
    if (current.deletedAt || !EDITABLE.has(current.status)) return outcome("exists", current, { ...exists, ...(await recordPublishedFromFile(db, current, actor)) });
    return outcome("exists", current, { ...exists, ...(await parkFromFile(db, current, actor, "create_push")) });
  }
  if (current.deletedAt) return outcome("skipped", current, { reason: `${url} is in the trash; restore it in Admin → Posts → Trash first` });
  const live = !EDITABLE.has(current.status);
  if (live && !(opts.updateLive && auth.canPublish)) {
    const how = opts.updateLive ? "this key can only edit drafts (scope posts:draft)" : "edit it in Admin → Posts";
    return outcome("skipped", current, { reason: `${url} is ${current.status}; ${how}`, ...(await recordPublishedFromFile(db, current, actor)) });
  }
  // D-200: readers never see a blank the author has not filled; the post stays as it is until the file is fixed.
  if (live) {
    const blanks = ownerBlanks(fields);
    if (blanks.length) throw new PostError(`${url} is ${current.status} and the file still has blanks to fill; the live post was not changed.`, 400, blanks);
  }
  // A post that was never published keeps no `updatedAt` (the schema refuses one without a publication date).
  let next: Partial<Fields> = current.publishedAt ? fields : { ...fields, updatedAt: null };
  const { gitItemOf, afterGitUpdate, enterCalendar, isParkedGitItem } = await import("./editorial/git-import");
  const git = live ? null : await gitItemOf(current.id, db);
  // A file without a cover keeps the post's (D-199 for a Git draft's calendar cover, D-200 for any post): covers are
  // often set in the admin or made by the calendar, and a push must not clear them. Remove a cover in Admin → Posts.
  if (!next.featuredImage && current.featuredImage) {
    const { featuredImage: _kept, ...rest } = next;
    void _kept;
    next = rest;
  }
  if (sameAsFile(current, next)) {
    if (git) return outcome("unchanged", current, { calendar: calendarOf(git.id, git.state) });
    // D-371: every draft sent as a file comes from the site's repository, so one with no calendar item is parked as a
    // Git article even when the file matches it: nothing is written to the post and nothing is spent.
    return outcome("unchanged", current, live ? await recordPublishedFromFile(db, current, actor) : await parkFromFile(db, current, actor, "unchanged_push"));
  }
  // baseVersion: if an editor saved or published it since it was read above, the write is refused (409).
  const updated = await updatePost(actor, current.id, next, { baseVersion: current.version });
  const extra: Partial<PushOutcome> = updated.warnings?.length ? { warnings: updated.warnings } : {};
  if (!live) {
    // D-366: a draft from the repository that has no Git item yet (made by the content sync, or pushed before D-199),
    // or whose item is waiting with nothing prepared, enters the calendar now like a new push: images, lab check and
    // quality check. A draft that belongs to another calendar item (a crew draft) keeps it and is only updated.
    const { pushHasPublishRights } = await import("./editorial/governance");
    const publishRights = pushHasPublishRights(auth);
    if (git && !isParkedGitItem(git)) extra.calendar = calendarOf(git.id, await afterGitUpdate(git, actor, db, { publishRights }));
    else if (git || !(await inCalendar(db, current.id))) {
      try {
        const entered = await enterCalendar(updated, actor, db, { publishRights });
        extra.calendar = calendarOf(entered.calendarId, entered.state);
      } catch (err) {
        // The post is saved; without its calendar item it stays a plain draft, as before.
        extra.warnings = [...(extra.warnings ?? []), `Not added to the editorial calendar (${err instanceof Error ? err.message : String(err)}): it is a plain draft in Admin → Posts.`];
      }
    }
  }
  // D-437: a live post updated from its file (the site's normal push, --update-live) is a Git article too.
  if (live) {
    const recorded = await recordPublishedFromFile(db, updated, actor);
    if (recorded.calendar) extra.calendar = recorded.calendar;
    if (recorded.warnings) extra.warnings = [...(extra.warnings ?? []), ...recorded.warnings];
  }
  return outcome("updated", updated, extra);
}
