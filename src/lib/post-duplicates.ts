import { and, eq, inArray, isNull } from "drizzle-orm";
import { schema, type Db } from "@/db";

/**
 * Duplicate posts. Three pairs of posts on one subject went live in November 2026, each pair with the same title or
 * meta description under two addresses: one copy pushed from the site's repository, one made in the admin. Every
 * create path looked only at the slug, so a second address was a new post.
 *
 * A post is a duplicate of another when they share a title (the title or the search title of either) or a meta
 * description (the description or the search description of either), compared after normalizeText: letter case,
 * accents, punctuation and spacing do not make two texts different. There is no similarity score and so no threshold:
 * two posts only count as duplicates when they say the same thing in the same words.
 *
 * Only posts readers see, or will see at their time, count: published and scheduled, in any collection, not in the
 * trash. lib/posts.ts decides when the check runs and what it does: refuse, warn, or let an admin's "Publish this
 * copy anyway" through.
 */

/** Statuses whose posts are live now or at their time. */
export const LIVE_STATUSES = ["published", "scheduled"] as const;
export const isLiveStatus = (status: string) => (LIVE_STATUSES as readonly string[]).includes(status);

export type DuplicateText = { title: string; seoTitle?: string | null; description: string; seoDescription?: string | null };
export type DuplicateField = "title" | "description";
/** A live post that says the same as the one being saved, and in which field(s). */
export type DuplicatePost = { id: string; path: string; status: string; fields: DuplicateField[] };
type Candidate = DuplicateText & { id: string; collection: string; slug: string; status: string };

/** Lower case, accents dropped, every run of characters that is not a letter or digit as one space. */
export function normalizeText(text: string | null | undefined): string {
  return (text ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const texts = (...values: (string | null | undefined)[]) => new Set(values.map(normalizeText).filter(Boolean));
const titlesOf = (p: DuplicateText) => texts(p.title, p.seoTitle);
const descriptionsOf = (p: DuplicateText) => texts(p.description, p.seoDescription);
const meet = (a: Set<string>, b: Set<string>) => [...a].some((x) => b.has(x));
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/** The posts among `others` that share a title or a meta description with `post`. Pure. */
export function duplicatesAmong(post: DuplicateText, others: Candidate[]): DuplicatePost[] {
  const titles = titlesOf(post);
  const descriptions = descriptionsOf(post);
  const found: DuplicatePost[] = [];
  for (const o of others) {
    const fields: DuplicateField[] = [];
    if (meet(titles, titlesOf(o))) fields.push("title");
    if (meet(descriptions, descriptionsOf(o))) fields.push("description");
    if (fields.length) found.push({ id: o.id, path: `/${o.collection}/${o.slug}`, status: o.status, fields });
  }
  return found;
}

/**
 * What a save changes of what the check compares: a live post whose title (or search title) or description (or search
 * description) changes is checked again, for that field only. [] when neither changed.
 */
export function changedDuplicateFields(before: DuplicateText, after: DuplicateText): DuplicateField[] {
  const changed: DuplicateField[] = [];
  if (!sameSet(titlesOf(before), titlesOf(after))) changed.push("title");
  if (!sameSet(descriptionsOf(before), descriptionsOf(after))) changed.push("description");
  return changed;
}

/** Only the matches on `fields` (the fields a save changed), each narrowed to them. */
export function onlyFields(found: DuplicatePost[], fields: DuplicateField[]): DuplicatePost[] {
  return found.map((d) => ({ ...d, fields: d.fields.filter((f) => fields.includes(f)) })).filter((d) => d.fields.length > 0);
}

/** Live posts (published or scheduled, not trashed, any collection) that share a title or meta description with `post`. */
export async function findDuplicatePosts(db: Db, post: DuplicateText, selfId?: string): Promise<DuplicatePost[]> {
  if (!titlesOf(post).size && !descriptionsOf(post).size) return [];
  const p = schema.post;
  const rows = await db
    .select({ id: p.id, collection: p.collection, slug: p.slug, status: p.status, title: p.title, seoTitle: p.seoTitle, description: p.description, seoDescription: p.seoDescription })
    .from(p)
    .where(and(inArray(p.status, [...LIVE_STATUSES]), isNull(p.deletedAt)));
  return duplicatesAmong(post, rows.filter((r) => r.id !== selfId));
}

/** One line per duplicate, for the API's and the editor's list of issues. Names the existing post's address. */
export function duplicateIssues(found: DuplicatePost[]): string[] {
  return found.map((d) => {
    const both = d.fields.length === 2;
    const what = both ? "this title and meta description" : d.fields[0] === "title" ? "this title" : "this meta description";
    const fix = both ? "" : d.fields[0] === "title" ? ", or give this post a title of its own" : ", or give this post a meta description of its own";
    return `${d.fields[0]}: ${d.path} (${d.status}) already has ${what}. Update that post instead of adding a second copy${fix}.`;
  });
}

/**
 * The post a public address now redirects to, when it is a post (not in the trash): the address belonged to a post
 * whose slug or collection was changed in the admin (posts.ts records old → new). A file pushed again under the old
 * address would otherwise become a second copy of that post. Null when the address has no such redirect.
 */
export async function movedPost(db: Db, path: string): Promise<{ id: string; path: string; status: string } | null> {
  const [redirect] = await db.select({ to: schema.redirect.toPath, gone: schema.redirect.gone }).from(schema.redirect).where(eq(schema.redirect.fromPath, path));
  if (!redirect || redirect.gone) return null;
  const target = /^\/([a-z]+)\/([a-z0-9-]+)$/.exec(redirect.to);
  if (!target) return null;
  const p = schema.post;
  const [row] = await db
    .select({ id: p.id, status: p.status })
    .from(p)
    .where(and(eq(p.collection, target[1]!), eq(p.slug, target[2]!), isNull(p.deletedAt)));
  return row ? { id: row.id, path: redirect.to, status: row.status } : null;
}
