import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { isGone } from "@/config/gone";
import { redirectFor } from "@/config/redirects";
import { articlePathParts, normalizeUrl, siteOrigin } from "../seo-intel/urls";

/**
 * KAN-221 (D-426): which URLs may be submitted to a search engine. Only public, published, canonical URLs of this
 * site's own origin (the authorised origin: SITE_URL, apex or www) are eligible; every other candidate is excluded with
 * a reason and never leaves the site. Checked when a submission is requested AND again right before it is sent, so a
 * post unpublished, trashed, noindexed or redirected after approval is not sent.
 *
 * Order (first match wins): invalid → foreign origin → private path → duplicate (same normalised URL twice in one
 * request) → the site folder's 308 / 410 rules (they win over live content) → the post (deleted, not published,
 * noindex, canonical elsewhere) → an Admin → Redirects row (applies only where nothing is live) → a listed page of the
 * sitemap → not found.
 */
export const EXCLUSION_REASONS = ["invalid", "foreign_origin", "private", "duplicate", "redirected", "deleted", "draft", "noindex", "non_canonical", "not_found"] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

/** Paths that are never public: the admin, the APIs, accounts, sign-in, setup, previews, Next internals and the agent callbacks. */
export const PRIVATE_PATH = /^\/(admin|api|account|login|setup|preview|_next|internal)(\/|$)/;

export type PostState = { id: string; status: string; publishedAt: Date | null; deletedAt: Date | null; noindex: boolean; canonicalUrl: string | null; version: number };
export type Snapshot = {
  origin: URL;
  /** Posts by path (/collection/slug), deleted ones included. */
  posts: Map<string, PostState>;
  /** Admin → Redirects rows by from-path (lower case). */
  redirects: Map<string, { to: string; gone: boolean }>;
  /** The site folder's rules (config/redirects.json, config/gone.json). */
  fileRule: (path: string) => "redirect" | "gone" | null;
  /** Non-article pages the sitemap lists (home, collections, categories, pages…). */
  listedPaths: Set<string>;
};

export type EligibleUrl = { url: string; path: string; revision: string; articleId: string | null };
export type ExcludedUrl = { input: string; url: string | null; reason: ExclusionReason; detail: string };
export type Eligibility = { eligible: EligibleUrl[]; excluded: ExcludedUrl[] };

const DETAIL: Record<ExclusionReason, string> = {
  invalid: "Not an http(s) URL or site path.",
  foreign_origin: "Not on this site's authorised origin.",
  private: "A private path (admin, API, account, preview…): never sent to a search engine.",
  duplicate: "The same URL appears more than once in this request.",
  redirected: "This URL redirects; submit the page it redirects to.",
  deleted: "The page was deleted or answers 410 Gone.",
  draft: "Not published (a draft, in review, scheduled or archived).",
  noindex: "Marked noindex.",
  non_canonical: "Its canonical URL is another page; submit the canonical one.",
  not_found: "Not a published page of this site.",
};

export function checkEligibility(inputs: string[], snap: Snapshot, now = new Date()): Eligibility {
  const eligible: EligibleUrl[] = [];
  const excluded: ExcludedUrl[] = [];
  const seen = new Set<string>();
  const day = now.toISOString().slice(0, 10);
  const out = (input: string, url: string | null, reason: ExclusionReason, detail = DETAIL[reason]) => excluded.push({ input, url, reason, detail });
  for (const raw of inputs) {
    const input = String(raw ?? "").trim();
    const n = input ? normalizeUrl(input, snap.origin) : null;
    if (!n) {
      out(input, null, "invalid");
      continue;
    }
    if (!n.internal) {
      out(input, n.url, "foreign_origin");
      continue;
    }
    if (PRIVATE_PATH.test(n.path)) {
      out(input, n.url, "private");
      continue;
    }
    if (seen.has(n.url)) {
      out(input, n.url, "duplicate");
      continue;
    }
    seen.add(n.url);
    const file = snap.fileRule(n.path);
    if (file) {
      out(input, n.url, file === "gone" ? "deleted" : "redirected");
      continue;
    }
    const post = articlePathParts(n.path) ? snap.posts.get(n.path) : undefined;
    const live = post && !post.deletedAt && post.status === "published" && (!post.publishedAt || post.publishedAt <= now);
    if (post && !live) {
      const redirect = snap.redirects.get(n.path);
      if (post.deletedAt) out(input, n.url, redirect && !redirect.gone ? "redirected" : "deleted");
      else out(input, n.url, "draft");
      continue;
    }
    if (post) {
      if (post.noindex) {
        out(input, n.url, "noindex");
        continue;
      }
      const canonical = post.canonicalUrl ? normalizeUrl(post.canonicalUrl, snap.origin)?.url : null;
      if (canonical && canonical !== n.url) {
        out(input, n.url, "non_canonical", `Its canonical URL is ${canonical}; submit that one.`);
        continue;
      }
      eligible.push({ url: n.url, path: n.path, revision: `v${post.version}`, articleId: post.id });
      continue;
    }
    const redirect = snap.redirects.get(n.path);
    if (redirect) {
      out(input, n.url, redirect.gone ? "deleted" : "redirected");
      continue;
    }
    if (snap.listedPaths.has(n.path)) {
      eligible.push({ url: n.url, path: n.path, revision: `page:${day}`, articleId: null });
      continue;
    }
    out(input, n.url, "not_found");
  }
  return { eligible, excluded };
}

/** Count of exclusions by reason, for the audit log and the API (never the private URLs themselves). */
export function exclusionCounts(excluded: ExcludedUrl[]): Partial<Record<ExclusionReason, number>> {
  const out: Partial<Record<ExclusionReason, number>> = {};
  for (const e of excluded) out[e.reason] = (out[e.reason] ?? 0) + 1;
  return out;
}

/** What the API returns for an exclusion: a private or foreign URL is named only by its reason. */
export function publicExclusion(e: ExcludedUrl): ExcludedUrl {
  return e.reason === "private" || e.reason === "foreign_origin" || e.reason === "invalid" ? { input: "", url: null, reason: e.reason, detail: e.detail } : e;
}

/** Non-article paths of the sitemap (home, collections, categories, authors, pages…); empty when it cannot be built. */
async function sitemapPaths(): Promise<Set<string>> {
  try {
    const { sitemapEntries } = await import("../seo/sitemap");
    return new Set((await sitemapEntries()).filter((e) => e.kind !== "article").map((e) => normalizeUrl(e.path)?.path ?? e.path));
  } catch {
    return new Set();
  }
}

/** Read the snapshot the check needs: posts, Admin → Redirects, the site folder's rules and the sitemap's pages. */
export async function loadSnapshot(db: Db, opts: { origin?: URL; listedPaths?: Set<string>; fileRule?: Snapshot["fileRule"] } = {}): Promise<Snapshot> {
  const origin = opts.origin ?? siteOrigin();
  const posts = rowsOf<{ id: string; collection: string; slug: string; status: string; published_at: string | null; deleted_at: string | null; noindex: boolean; canonical_url: string | null; version: number }>(
    await db.execute(sql`select id, collection, slug, status, published_at, deleted_at, noindex, canonical_url, version from post`),
  );
  const redirects = rowsOf<{ from_path: string; to_path: string; gone: boolean }>(await db.execute(sql`select from_path, to_path, gone from redirect`));
  return {
    origin,
    posts: new Map(
      posts.map((p) => [
        `/${p.collection}/${p.slug}`.toLowerCase(),
        { id: p.id, status: p.status, publishedAt: p.published_at ? new Date(p.published_at) : null, deletedAt: p.deleted_at ? new Date(p.deleted_at) : null, noindex: Boolean(p.noindex), canonicalUrl: p.canonical_url, version: Number(p.version) },
      ]),
    ),
    redirects: new Map(redirects.map((r) => [r.from_path.toLowerCase().replace(/(.)\/+$/, "$1"), { to: r.to_path, gone: Boolean(r.gone) }])),
    fileRule: opts.fileRule ?? ((path) => (isGone(path) ? "gone" : redirectFor(path) !== undefined ? "redirect" : null)),
    listedPaths: opts.listedPaths ?? (await sitemapPaths()),
  };
}
