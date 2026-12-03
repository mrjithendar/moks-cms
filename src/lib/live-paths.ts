import fs from "node:fs";
import path from "node:path";
import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { collections, tagSlug, type Collection } from "@/config/taxonomy";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { publicRoot } from "./images";

/**
 * Does a path show something on the site now? Used by the redirect manager (lib/redirect-manager.ts: a redirect from a
 * live URL is refused) and by the proxy (lib/redirects.ts: live content wins over a database redirect, as it always
 * did, D-122).
 *
 * Small indexed queries, not the content store: the proxy asks this whenever a database redirect matches, and must not
 * load every post to answer. The rules are the content store's (lib/content): a post is live when it is published, its
 * time has come and it is not in the trash; a page or an author profile when its row exists; a category from
 * lib/categories (its built-in list until the table has rows); a tag when a live post has it. On a fresh installation
 * (no post, page or author in the database yet) the site serves the bundled content, so the content store answers then.
 * A row the content store skips as invalid counts as live here; its page then 404s and looks the redirect up itself.
 */

/**
 * First path segments the application itself serves (src/app): never a redirect source, whatever follows. Content
 * under /blog, /news, /projects, /category, /tag and /authors is checked against the data instead (a renamed post's
 * old address is a redirect source). tests/redirect-manager.test.tsx fails when a top-level route of src/app is missing.
 */
export const APP_SEGMENTS: ReadonlySet<string> = new Set([
  ".well-known", "_next", "account", "admin", "ads.txt", "ai-assistants", "api", "favicon.ico", "feed.xml", "forgot-password",
  "hire-me", "icon.svg", "images", "invoice", "llms.txt", "login", "manifest.webmanifest", "mcp-oauth", "media",
  "news-sitemap.xml", "opengraph-image", "preview", "python-practice", "reset-password", "robots.txt", "search",
  "search-index.json", "setup", "sitemap", "sitemap.xml", "user-manual", "video-sitemap.xml",
]);

function segments(p: string): string[] | null {
  try {
    return p.split("/").slice(1).map((s) => decodeURIComponent(s));
  } catch {
    return null; // malformed escape: no page has it
  }
}

/** A file under public/ (served as is, before any page). */
function publicFile(p: string): boolean {
  try {
    const root = path.resolve(publicRoot());
    const file = path.resolve(root, `.${decodeURIComponent(p)}`);
    return file.startsWith(`${root}${path.sep}`) && fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

type Data = {
  post(collection: Collection, slug: string): Promise<string | null>;
  page(slug: string): Promise<boolean>;
  author(slug: string): Promise<boolean>;
  tag(slug: string): Promise<boolean>;
};

const live = () => and(eq(schema.post.status, "published"), isNull(schema.post.deletedAt), isNotNull(schema.post.publishedAt), lte(schema.post.publishedAt, sql`now()`));

/** The database, one small query per question. */
const database: Data = {
  async post(collection, slug) {
    const db = await getDb();
    const [row] = await db.select({ title: schema.post.title }).from(schema.post).where(and(eq(schema.post.collection, collection), eq(schema.post.slug, slug), live())).limit(1);
    return row?.title ?? null;
  },
  async page(slug) {
    const db = await getDb();
    return (await db.select({ slug: schema.page.slug }).from(schema.page).where(and(eq(schema.page.slug, slug), isNull(schema.page.deletedAt))).limit(1)).length > 0;
  },
  async author(slug) {
    const db = await getDb();
    return (await db.select({ slug: schema.authorProfile.slug }).from(schema.authorProfile).where(eq(schema.authorProfile.slug, slug)).limit(1)).length > 0;
  },
  async tag(slug) {
    const db = await getDb();
    const rows = await db.selectDistinct({ tag: sql<string>`unnest(${schema.post.tags})` }).from(schema.post).where(live());
    return rows.some((r) => tagSlug(r.tag) === slug);
  },
};

/** The bundled content a fresh installation serves (lib/content), for the same questions. */
const bundled: Data = {
  async post(collection, slug) {
    const { getPublishedArticle } = await import("./content");
    return (await getPublishedArticle(collection, slug, { preview: false }))?.frontmatter.title ?? null;
  },
  async page(slug) {
    const { getPage } = await import("./content");
    return Boolean(await getPage(slug));
  },
  async author(slug) {
    const { getAuthor } = await import("./content");
    return Boolean(await getAuthor(slug));
  },
  async tag(slug) {
    const { articlesWithTag } = await import("./content");
    return (await articlesWithTag(slug, { preview: false })).length > 0;
  },
};

async function source(): Promise<Data> {
  const db = await getDb();
  const [row] = rowsOf<{ filled: boolean }>(await db.execute(sql`select (exists (select 1 from post) or exists (select 1 from page) or exists (select 1 from author_profile)) as filled`));
  return row?.filled ? database : bundled;
}

/**
 * Why `p` (a normalised path: leading slash, no trailing slash, no query) is live, in words for the admin; null when
 * nothing is published there. Errors propagate: callers decide what an unknown answer means.
 */
export async function liveReason(p: string): Promise<string | null> {
  if (p === "/" || p === "") return "it is the home page";
  const parts = segments(p);
  if (!parts || parts.some((s) => s === "")) return null;
  const [a, b] = parts as [string, string | undefined];
  if (APP_SEGMENTS.has(a)) return `the site itself serves /${a}`;
  if ((collections as readonly string[]).includes(a)) {
    if (parts.length === 1 || b === "page") return `it is the /${a} listing`;
    if (b === "feed.xml" && parts.length === 2) return `the site itself serves /${a}/feed.xml`;
    if (parts.length !== 2) return null;
    const title = await (await source()).post(a as Collection, b!);
    return title !== null ? `a published post is there (“${title}”)` : null;
  }
  if (a === "category") {
    if (!b) return null;
    const { getCategoryMap } = await import("./categories");
    return (await getCategoryMap()).has(b) ? `category “${b}” exists` : null;
  }
  if (a === "authors") return b && (await (await source()).author(b)) ? `author “${b}” has a profile there` : null;
  if (a === "tag") return b && (await (await source()).tag(b)) ? `published posts are tagged “${b}”` : null;
  if (parts.length === 1 && (await (await source()).page(a))) return "a page (Admin → Pages) is there";
  return publicFile(p) ? "a file in public/ is there" : null;
}
