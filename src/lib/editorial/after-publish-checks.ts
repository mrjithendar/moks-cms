import "server-only";
import { sql } from "drizzle-orm";
import { isRedirectedOrGone } from "@/config/redirects";
import { collections } from "@/config/taxonomy";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";

/**
 * The checks after publication that read the site, not the live page alone (Phase 12, D-354): the published revision,
 * the after-publish work (caches, Cloudflare, moks-rag, IndexNow), sitemap inclusion, the article's internal links and
 * the promotion hand-off. They are deterministic, cost nothing, publish nothing and change nothing, so the live check
 * and its retries can run them as often as they like. Each returns `ok` and a sentence a person can act on.
 */
export type AfterPublishCheck = { key: string; ok: boolean; detail: string };

type PublicationFacts = {
  publicationId: string;
  postId: string;
  /** The version the attempt published (seo_publications.post_version). */
  publishedVersion: number | null;
  /** "/blog/my-post" */
  path: string;
  /** The live page's HTML, when it was fetched. */
  html: string | null;
  origin: string;
  /** When the check runs: the sitemap lists a post only once its publication time has passed. */
  now?: Date;
};

export async function afterPublishChecks(db: Db, f: PublicationFacts, deps: { sitemapPaths?: () => Promise<Set<string>> } = {}): Promise<AfterPublishCheck[]> {
  const [p] = rowsOf<{ status: string; version: number; deleted: boolean; noindex: boolean; canonical_url: string | null; published_at: string | Date | null; after_publish_at: string | null; after_publish_error: string | null }>(
    await db.execute(sql`
      select p.status, p.version, p.deleted_at is not null as deleted, p.noindex, p.canonical_url, p.published_at, sp.after_publish_at, sp.after_publish_error
      from seo_publications sp join post p on p.id = sp.post_id where sp.id = ${f.publicationId}`),
  );
  if (!p) return [{ key: "revision", ok: false, detail: "The post of this publication no longer exists." }];
  const live = p.status === "published" && !p.deleted;
  return [
    revisionCheck(p, f.publishedVersion, live),
    followUpCheck(p),
    await sitemapCheck(
      f.path,
      live,
      { noindex: p.noindex, canonicalElsewhere: canonicalElsewhere(p.canonical_url, f.origin, f.path), later: later(p.published_at, f.now ?? new Date()) },
      deps.sitemapPaths ?? (() => defaultSitemapPaths(f.now)),
    ),
    await internalLinksCheck(db, f, live),
    await promotionCheck(db, f.postId, live, p.noindex),
  ];
}

function revisionCheck(p: { version: number }, published: number | null, live: boolean): AfterPublishCheck {
  if (!live) return { key: "revision", ok: false, detail: "The post is no longer published." };
  if (published === null) return { key: "revision", ok: true, detail: `version ${p.version} is live` };
  if (p.version === published) return { key: "revision", ok: true, detail: `the published version (${published}) is the live one` };
  // An edit after publication is a new revision readers see; the page checks above are of that one.
  return { key: "revision", ok: true, detail: `published version ${published}; edited since, version ${p.version} is live` };
}

function followUpCheck(p: { after_publish_at: string | null; after_publish_error: string | null }): AfterPublishCheck {
  if (p.after_publish_at && !p.after_publish_error) return { key: "follow_up", ok: true, detail: "caches cleared, search engines and the article index notified" };
  if (p.after_publish_at) return { key: "follow_up", ok: true, detail: p.after_publish_error ?? "nothing left to do" };
  return {
    key: "follow_up",
    ok: false,
    detail: `caches, search engine submission or the article index not done yet${p.after_publish_error ? `: ${p.after_publish_error.slice(0, 200)}` : ""} (retried by the editorial tick, without publishing again)`,
  };
}

function canonicalElsewhere(canonical: string | null, origin: string, path: string): boolean {
  const c = canonical?.trim();
  if (!c) return false;
  return c !== `${origin}${path}` && c !== path;
}

/** The publication time when it is still ahead ("2027-07-01T05:31:00.000Z"), else null. */
function later(publishedAt: string | Date | null, now: Date): string | null {
  if (!publishedAt) return null;
  const at = new Date(publishedAt);
  return at.getTime() > now.getTime() ? at.toISOString() : null;
}

async function defaultSitemapPaths(now?: Date): Promise<Set<string>> {
  const { sitemapEntries } = await import("@/lib/seo/sitemap");
  return new Set((await sitemapEntries(now)).map((e) => e.path));
}

async function sitemapCheck(path: string, live: boolean, why: { noindex: boolean; canonicalElsewhere: boolean; later: string | null }, paths: () => Promise<Set<string>>): Promise<AfterPublishCheck> {
  // The same rule both sitemaps use (getPublishedContent + isListedArticle): these are left out on purpose.
  const reason = !live ? "the post is no longer published" : why.later ? `its publication time (${why.later}) has not come yet` : why.noindex ? "the post is marked noindex" : why.canonicalElsewhere ? "its canonical URL points elsewhere" : isRedirectedOrGone(path) ? "its URL redirects or is gone" : null;
  let listed: boolean;
  try {
    listed = (await paths()).has(path);
  } catch (err) {
    return { key: "sitemap", ok: false, detail: `the sitemap could not be built: ${(err as Error).message.slice(0, 200)}` };
  }
  if (reason) return { key: "sitemap", ok: !listed, detail: listed ? `listed in the sitemap although ${reason}` : `left out of the sitemap on purpose: ${reason}` };
  return { key: "sitemap", ok: listed, detail: listed ? `listed in /sitemap.xml as ${path}` : `not in /sitemap.xml yet (${path})` };
}

/** Links in the article to the site's own articles (/blog/slug, /news/slug, /projects/slug). */
export function internalArticleLinks(html: string, origin: string): string[] {
  const article = /<article[\s\S]*?<\/article>/i.exec(html)?.[0] ?? html;
  const out = new Set<string>();
  const host = origin.replace(/\/+$/, "");
  for (const m of article.matchAll(/<a\b[^>]*\bhref=["']([^"'#?]+)[^"']*["']/gi)) {
    let href = m[1]!;
    if (href.startsWith(host)) href = href.slice(host.length) || "/";
    if (!href.startsWith("/") || href.startsWith("//")) continue;
    const parts = href.replace(/\/+$/, "").split("/");
    if (parts.length === 3 && (collections as readonly string[]).includes(parts[1]!) && parts[2]) out.add(`/${parts[1]}/${parts[2]}`);
  }
  return [...out];
}

async function internalLinksCheck(db: Db, f: PublicationFacts, live: boolean): Promise<AfterPublishCheck> {
  if (!live) return { key: "internal_links", ok: true, detail: "not checked: the post is no longer published" };
  if (f.html === null) return { key: "internal_links", ok: true, detail: "not checked: the live page could not be read (the status check fails instead)" };
  const links = internalArticleLinks(f.html, f.origin).filter((l) => l !== f.path);
  const [inbound] = rowsOf<{ n: number }>(
    await db.execute(sql`select count(*)::int as n from seo_internal_link_suggestions where target_article_id = ${f.postId} and status = 'suggested'`),
  );
  const suggested = Number(inbound?.n ?? 0);
  const linkingLine = suggested ? `; ${suggested} link suggestion${suggested === 1 ? "" : "s"} to it from other articles` : "; the weekly internal linking run suggests links to it from other articles";
  if (!links.length) return { key: "internal_links", ok: true, detail: `no links to other articles${linkingLine}` };
  const published = new Set(
    rowsOf<{ path: string }>(
      await db.execute(sql`
        select '/' || collection || '/' || slug as path from post
        where status = 'published' and deleted_at is null and ('/' || collection || '/' || slug) in (${sql.join(links.map((l) => sql`${l}`), sql`, `)})`),
    ).map((r) => r.path),
  );
  const dead = links.filter((l) => !published.has(l) && !isRedirectedOrGone(l));
  if (dead.length) return { key: "internal_links", ok: false, detail: `links to ${dead.length} article${dead.length === 1 ? "" : "s"} that are not published: ${dead.slice(0, 5).join(", ")}` };
  return { key: "internal_links", ok: true, detail: `${links.length} link${links.length === 1 ? "" : "s"} to published articles${linkingLine}` };
}

async function promotionCheck(db: Db, postId: string, live: boolean, noindex: boolean): Promise<AfterPublishCheck> {
  const { getPromotionSettings } = await import("@/lib/seo-intel/promotion/settings");
  const s = await getPromotionSettings();
  if (!s.enabled) return { key: "promotion", ok: true, detail: "promotion is off (Settings), nothing handed over" };
  if (!live || noindex) return { key: "promotion", ok: true, detail: "not handed to promotion: only published, indexable articles are promoted" };
  const [o] = rowsOf<{ n: number; drafted: number }>(
    await db.execute(sql`select count(*)::int as n, count(*) filter (where status <> 'open')::int as drafted from seo_promo_opportunities where article_id = ${postId}`),
  );
  if (!o?.n) return { key: "promotion", ok: true, detail: "handed to promotion: the next promotion run scores its channels and drafts posts for review" };
  return { key: "promotion", ok: true, detail: `handed to promotion: ${o.n} channel${o.n === 1 ? "" : "s"} scored, ${o.drafted} drafted or decided` };
}
