import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { readServiceAccount, SCOPES } from "./google/auth";
import { googleJson } from "./google/http";
import { isIndexableHost } from "@/config/site";
import { AI_CRAWLERS, aiCrawlerAllowed, aiCrawlerExceptions, aiCrawlerPolicy, type AiCrawlerPolicy } from "@/lib/seo/ai-crawlers";
import { effectiveAiCrawlerPolicy, servedRobotsTxt } from "@/lib/seo/robots-settings";
import { structuredDataSummary, type LdProblem } from "@/lib/seo/structured-data-checks";
import { parseRobots, robotsAllows, safeFetcher, USER_AGENT, type FetchResult, type PageFetcher, type Robots } from "./crawler";
import type { RunContext, RunOutcome } from "./jobs";
import { normalizeUrl, siteOrigin } from "./urls";

/**
 * Weekly technical SEO audit of the public site (own host only). Checks: robots.txt, sitemaps, status codes,
 * redirect chains, canonicals, titles and meta descriptions (missing/duplicate), headings, alt text, JSON-LD
 * validity (and FAQPage matching the page, custom JSON-LD within the site's rules: D-130), Open Graph, viewport,
 * indexability (meta robots, X-Robots-Tag, canonical conflicts), broken internal links and orphaned pages; title and
 * description length, thin content, pages that seem to need JavaScript to show their text, slow responses, dead ends
 * (no internal links), click depth from the home page, and AI-crawler access (robots.txt against the site's effective policy: site.json's default with Settings → AI & SEO → Robots.txt & AI
 * crawlers laid over it, and the home page requested as each AI crawler), and whether the robots.txt served is the one
 * those settings produce (a stale CDN copy or a rule in front of the site shows here). Optional: URL Inspection
 * (Google's last-known state) and PageSpeed Insights / CrUX.
 * Private paths are never crawled.
 * A URL the edge turns away (HTTP 403 or 429, a Cloudflare challenge: `edgeBlock`) was not checked: it is not a
 * broken link or a bad status code. The scan records one `crawler_blocked` warning for all of them (on 2026-11-30 a
 * challenge that started partway through a crawl made 1,053 false errors).
 */
export type Issue = { url: string; check: string; severity: "error" | "warning" | "info"; message: string; detail?: Record<string, unknown> };
export type PageInfo = {
  url: string;
  status: number;
  redirects: FetchResult["redirects"];
  finalUrl: string;
  title: string | null;
  description: string | null;
  canonical: string | null;
  metaRobots: string | null;
  xRobots: string | null;
  h1: number;
  headingSkip: boolean;
  imgNoAlt: number;
  jsonLd: { valid: boolean; types: string[] }[];
  /** FAQPage and custom JSON-LD findings (D-130; lib/seo/structured-data-checks.ts). */
  ldProblems?: LdProblem[];
  /** KAN-221 (D-426): what is wrong with each malformed JSON-LD block (1-based block number and the problem). */
  ldErrors?: { block: number; problem: string }[];
  ogTitle: boolean;
  ogImage: boolean;
  viewport: boolean;
  links: string[];
  html: boolean;
  /** Words of visible text in <main> (the whole body when there is none), scripts, styles and navigation removed. */
  words: number;
  scripts: number;
  elapsedMs: number | null;
  error?: string;
  /** The edge turned the audit crawler away (edgeBlock); the page itself was not seen. */
  blocked?: EdgeBlock | null;
};

/** Thresholds for the content and performance checks. */
export const THIN_WORDS = 300;
export const JS_SHELL_WORDS = 50;
export const SLOW_MS = { info: 1500, warning: 3000 };
export const MAX_CLICK_DEPTH = 3;
export const TITLE_CHARS = { min: 15, max: 65 };
export const DESCRIPTION_CHARS = { min: 70, max: 160 };

export function visibleWords(body: string): number {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(body)?.[1] ?? /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(body)?.[1] ?? body;
  const text = decode(
    main
      .replace(/<(script|style|noscript|template|svg|nav|header|footer)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  );
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

const PRIVATE = /^\/(admin|api|account|login|setup|preview|_next)(\/|$)/;
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decode(m[2] ?? m[3] ?? "") : null;
};
const metaContent = (html: string, key: "name" | "property", value: string) => {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) if ((attr(m[0], key) ?? "").toLowerCase() === value) return attr(m[0], "content");
  return null;
};

/** A challenge page in the body. Only read on error answers: Cloudflare also adds its challenge-platform script to
 * normal 200 pages (bot detection), and that is not a challenge. */
const challengePage = (r: Pick<FetchResult, "status" | "body">) => r.status >= 400 && /cf-chl|challenge-platform|Just a moment\.\.\.|Attention Required!/i.test(r.body.slice(0, 20_000));

export type EdgeBlock = { status: number; challenge: boolean };

/**
 * The edge in front of the site (Cloudflare, a firewall, a rate limit) turned the request away, so the site's own
 * answer was never seen: HTTP 403 or 429, or a challenge (Cloudflare's `cf-mitigated: challenge` header, or a challenge
 * page on an error answer such as 503). It says nothing about the page, so it is never a broken link; 404, 410 and
 * other 5xx answers are not edge blocks and stay errors.
 */
export function edgeBlock(r: Pick<FetchResult, "status" | "headers" | "body">): EdgeBlock | null {
  const challenge = /challenge/i.test(r.headers["cf-mitigated"] ?? "") || challengePage(r);
  return challenge || r.status === 403 || r.status === 429 ? { status: r.status, challenge } : null;
}

export function parsePage(res: FetchResult, origin: URL): PageInfo {
  const blocked = edgeBlock(res);
  const html = (res.headers["content-type"] ?? "").includes("text/html");
  const body = html ? res.body : "";
  const head = body.slice(0, body.search(/<\/head>/i) > 0 ? body.search(/<\/head>/i) : body.length);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]?.trim() ?? null;
  const canonicalTag = [...head.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => (attr(t, "rel") ?? "").toLowerCase() === "canonical");
  const headings = [...body.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
  const ldErrors: { block: number; problem: string }[] = [];
  const jsonLd = [...body.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m, i) => {
    try {
      const v = JSON.parse(m[1]!) as unknown;
      const items = Array.isArray(v) ? v : (v as { "@graph"?: unknown[] })["@graph"] ?? [v];
      const types = (items as { "@type"?: string | string[] }[]).flatMap((i) => (Array.isArray(i?.["@type"]) ? i["@type"] : i?.["@type"] ? [i["@type"]] : []));
      ldErrors.push(...jsonLdShapeProblems(v, items).map((problem) => ({ block: i + 1, problem })));
      return { valid: types.length > 0, types };
    } catch (e) {
      ldErrors.push({ block: i + 1, problem: `not valid JSON (${(e as Error).message.slice(0, 120)})` });
      return { valid: false, types: [] };
    }
  });
  const links = [...body.matchAll(/<a\b[^>]*>/gi)]
    .map((m) => attr(m[0], "href"))
    .filter((h): h is string => Boolean(h) && !h!.startsWith("#") && !/^(mailto|tel|javascript):/i.test(h!))
    .map((h) => {
      try {
        return new URL(h, res.finalUrl).href;
      } catch {
        return null;
      }
    })
    .filter((h): h is string => h !== null && normalizeUrl(h, origin)?.internal === true);
  const canonical = canonicalTag ? attr(canonicalTag, "href") : null;
  return {
    url: res.url,
    status: res.status,
    redirects: res.redirects,
    finalUrl: res.finalUrl,
    title: title ? decode(title) : null,
    description: metaContent(head, "name", "description"),
    canonical,
    metaRobots: metaContent(head, "name", "robots"),
    xRobots: res.headers["x-robots-tag"] ?? null,
    h1: headings.filter((h) => h === 1).length,
    headingSkip: headings.some((h, i) => i > 0 && h > headings[i - 1]! + 1),
    imgNoAlt: [...body.matchAll(/<img\b[^>]*>/gi)].filter((m) => attr(m[0], "alt") === null).length,
    jsonLd,
    ldProblems: html && jsonLd.length ? structuredDataSummary(body, res.finalUrl, { canonical }).problems : [],
    ldErrors: html ? ldErrors : [],
    ogTitle: Boolean(metaContent(head, "property", "og:title")),
    ogImage: Boolean(metaContent(head, "property", "og:image")),
    viewport: Boolean(metaContent(head, "name", "viewport")),
    // A block or challenge page's links are the edge's, not the site's: they would skew orphans and click depth.
    links: blocked ? [] : [...new Set(links)],
    html,
    words: html ? visibleWords(body) : 0,
    scripts: [...body.matchAll(/<script\b/gi)].length,
    elapsedMs: res.elapsedMs ?? null,
    error: res.error,
    blocked,
  };
}

/**
 * KAN-221 (D-426): the shape problems of a parsed JSON-LD block that keep search engines from reading it: no
 * schema.org @context (on the block or every item) and items without @type.
 */
export function jsonLdShapeProblems(v: unknown, items: unknown[]): string[] {
  const out: string[] = [];
  const ctxOk = (x: unknown) => {
    const c = (x as { "@context"?: unknown } | null)?.["@context"];
    const list = Array.isArray(c) ? c : [c];
    return list.some((e) => (typeof e === "string" && /^https?:\/\/schema\.org\/?$/i.test(e)) || (typeof e === "object" && e !== null && typeof (e as { "@vocab"?: unknown })["@vocab"] === "string" && /schema\.org/i.test((e as { "@vocab": string })["@vocab"])));
  };
  const rootCtx = !Array.isArray(v) && ctxOk(v);
  if (!rootCtx && !items.every((i) => ctxOk(i))) out.push('no "@context": "https://schema.org"');
  const untyped = items.filter((i) => !(i as { "@type"?: unknown } | null)?.["@type"]).length;
  if (untyped) out.push(`${untyped} item(s) without "@type"`);
  return out;
}

export function parseSitemap(xml: string): { urls: string[]; sitemaps: string[] } {
  const locs = (tag: string) => [...xml.matchAll(new RegExp(`<${tag}>[\\s\\S]*?<loc>\\s*([^<]+?)\\s*</loc>`, "gi"))].map((m) => decode(m[1]!));
  return { urls: locs("url"), sitemaps: locs("sitemap") };
}

const noindex = (p: PageInfo) => /noindex/i.test(p.metaRobots ?? "") || /noindex/i.test(p.xRobots ?? "");

/** A URL the edge turned the audit crawler away from (robots.txt, a sitemap or a page). */
export type BlockedUrl = { url: string; block: EdgeBlock };

/**
 * One warning for everything the edge turned away in a scan, instead of an error per page and per link to it.
 * `links`: links on crawled pages that point at a blocked page (not counted as broken).
 */
export function crawlerBlockedIssue(blocked: BlockedUrl[], origin: URL, o: { crawled: number; links: number }): Issue | null {
  if (!blocked.length) return null;
  const kinds = new Map<string, number>();
  for (const b of blocked) {
    const k = b.block.challenge ? `challenge (HTTP ${b.block.status})` : `HTTP ${b.block.status}`;
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  const byKind = [...kinds].sort((a, b) => b[1] - a[1]);
  const agent = USER_AGENT.split("/")[0];
  return {
    url: new URL("/", origin).href,
    check: "crawler_blocked",
    severity: "warning",
    message: `The edge in front of the site (Cloudflare or another firewall) turned the audit crawler away on ${blocked.length} URL(s) (${byKind.map(([k, n]) => `${k} × ${n}`).join(", ")}), so they were not checked${o.links ? ` and the ${o.links} link(s) to them are not counted as broken` : ""}. Readers and search engines may still get these pages. Look for the crawler's requests (User-Agent ${agent}) in the CDN's security events and allow it, then scan again. Orphan and click-depth findings may be off until then (links on blocked pages could not be read).`,
    detail: { urls: blocked.length, crawled: o.crawled, links: o.links, byAnswer: Object.fromEntries(byKind), challenges: blocked.filter((b) => b.block.challenge).length, sample: blocked.slice(0, 20).map((b) => b.url) },
  };
}

/**
 * Pure checks over crawled pages (unit-tested). `edge`: robots.txt or sitemaps the edge turned away before the pages
 * were crawled; they join the pages' `crawler_blocked` warning.
 */
export function checkPages(pages: Map<string, PageInfo>, sitemapUrls: Set<string>, origin: URL, edge: BlockedUrl[] = []): Issue[] {
  const issues: Issue[] = [];
  const norm = (u: string) => normalizeUrl(u, origin)?.url ?? u;
  const inbound = new Map<string, number>();
  for (const p of pages.values()) for (const l of p.links) if (norm(l) !== norm(p.url)) inbound.set(norm(l), (inbound.get(norm(l)) ?? 0) + 1);
  const titles = new Map<string, string[]>();
  const descs = new Map<string, string[]>();
  const depth = clickDepths(pages, origin);
  const blocked: BlockedUrl[] = [...edge];
  let blockedLinks = 0;
  for (const p of pages.values()) {
    const u = p.url;
    if (p.error && p.status === 0) {
      issues.push({ url: u, check: "fetch_error", severity: "error", message: p.error });
      continue;
    }
    if (p.blocked) blocked.push({ url: u, block: p.blocked });
    else if (p.status >= 400) issues.push({ url: u, check: "status_code", severity: "error", message: `HTTP ${p.status}.`, detail: { linkedFrom: inbound.get(norm(u)) ?? 0, inSitemap: sitemapUrls.has(norm(u)) } });
    if (p.redirects.length > 1) issues.push({ url: u, check: "redirect_chain", severity: "warning", message: `Redirect chain of ${p.redirects.length} hops: ${[p.redirects[0]!.from, ...p.redirects.map((r) => r.to)].join(" → ")}.` });
    if (p.redirects.length && sitemapUrls.has(norm(u))) issues.push({ url: u, check: "sitemap_redirect", severity: "warning", message: "The sitemap lists a URL that redirects; list the final URL instead." });
    if (!p.blocked && p.elapsedMs !== null && p.elapsedMs >= SLOW_MS.info) issues.push({ url: u, check: "slow_response", severity: p.elapsedMs >= SLOW_MS.warning ? "warning" : "info", message: `Took ${(p.elapsedMs / 1000).toFixed(1)} s to answer (audit crawler, redirects included).`, detail: { elapsedMs: p.elapsedMs } });
    if (p.status !== 200 || !p.html) continue;
    const indexable = !noindex(p);
    const isHome = new URL(norm(u)).pathname === "/";
    if (indexable && !isHome && sitemapUrls.has(norm(u))) {
      if (p.words < JS_SHELL_WORDS && p.scripts > 0) issues.push({ url: u, check: "js_rendering", severity: "warning", message: `Only ${p.words} words in the HTML: the text seems to need JavaScript, which AI crawlers and some search crawlers do not run.`, detail: { words: p.words, scripts: p.scripts } });
      else if (p.words < THIN_WORDS) issues.push({ url: u, check: "thin_content", severity: "warning", message: `Thin content: ${p.words} words of main text (under ${THIN_WORDS}).`, detail: { words: p.words } });
    }
    if (!p.links.some((l) => norm(l) !== norm(u))) issues.push({ url: u, check: "dead_end", severity: "warning", message: "No links to other pages on this site: readers and crawlers stop here." });
    const d = depth.get(norm(u));
    if (indexable && d !== undefined && d > MAX_CLICK_DEPTH) issues.push({ url: u, check: "click_depth", severity: d > MAX_CLICK_DEPTH + 1 ? "warning" : "info", message: `${d} clicks from the home page (keep important pages within ${MAX_CLICK_DEPTH}).`, detail: { depth: d } });
    if (p.title && (p.title.length < TITLE_CHARS.min || p.title.length > TITLE_CHARS.max)) issues.push({ url: u, check: "title_length", severity: "info", message: `Title is ${p.title.length} characters (aim for ${TITLE_CHARS.min}–${TITLE_CHARS.max}; longer ones are cut off in results).` });
    if (p.description && (p.description.length < DESCRIPTION_CHARS.min || p.description.length > DESCRIPTION_CHARS.max)) issues.push({ url: u, check: "description_length", severity: "info", message: `Meta description is ${p.description.length} characters (aim for ${DESCRIPTION_CHARS.min}–${DESCRIPTION_CHARS.max}).` });
    const canon = p.canonical ? norm(p.canonical) : null;
    if (!p.canonical) issues.push({ url: u, check: "canonical", severity: "warning", message: "No canonical link." });
    else if (canon !== norm(p.finalUrl)) {
      issues.push({ url: u, check: "canonical", severity: sitemapUrls.has(norm(u)) ? "warning" : "info", message: `Canonical points to ${p.canonical}.`, detail: { inSitemap: sitemapUrls.has(norm(u)) } });
      const target = pages.get(canon!);
      if (target && !target.blocked && target.status !== 200) issues.push({ url: u, check: "canonical", severity: "error", message: `Canonical target answers HTTP ${target.status}.` });
    }
    if (!p.title) issues.push({ url: u, check: "title", severity: "error", message: "Missing <title>." });
    else titles.set(p.title, [...(titles.get(p.title) ?? []), u]);
    if (!p.description) issues.push({ url: u, check: "meta_description", severity: "warning", message: "Missing meta description." });
    else descs.set(p.description, [...(descs.get(p.description) ?? []), u]);
    if (p.h1 === 0) issues.push({ url: u, check: "headings", severity: "warning", message: "No H1." });
    if (p.h1 > 1) issues.push({ url: u, check: "headings", severity: "info", message: `${p.h1} H1 elements.` });
    if (p.headingSkip) issues.push({ url: u, check: "headings", severity: "info", message: "Heading levels skip (e.g. H2 → H4)." });
    if (p.imgNoAlt) issues.push({ url: u, check: "alt_text", severity: "warning", message: `${p.imgNoAlt} image(s) without an alt attribute.` });
    if (p.jsonLd.some((j) => !j.valid)) issues.push({ url: u, check: "json_ld", severity: "error", message: "A JSON-LD block is not valid JSON or has no @type." });
    for (const x of p.ldProblems ?? []) issues.push({ url: u, check: x.check, severity: x.severity, message: x.message });
    if (!p.ogTitle || !p.ogImage) issues.push({ url: u, check: "open_graph", severity: "info", message: `Missing ${[!p.ogTitle && "og:title", !p.ogImage && "og:image"].filter(Boolean).join(" and ")}.` });
    if (!p.viewport) issues.push({ url: u, check: "viewport", severity: "error", message: "No viewport meta tag." });
    if (noindex(p) && sitemapUrls.has(norm(u))) issues.push({ url: u, check: "indexability", severity: "error", message: "Listed in the sitemap but marked noindex.", detail: { metaRobots: p.metaRobots, xRobotsTag: p.xRobots } });
    if (noindex(p) && canon && canon !== norm(p.finalUrl)) issues.push({ url: u, check: "indexability", severity: "warning", message: "noindex combined with a canonical to another URL sends conflicting signals." });
    for (const l of p.links) {
      const t = pages.get(norm(l));
      if (t?.blocked) blockedLinks++;
      else if (t && t.status >= 400) issues.push({ url: u, check: "broken_link", severity: "error", message: `Links to ${new URL(l).pathname} (HTTP ${t.status}).`, detail: { target: new URL(l).pathname, status: t.status } });
    }
  }
  const edgeIssue = crawlerBlockedIssue(blocked, origin, { crawled: pages.size, links: blockedLinks });
  if (edgeIssue) issues.push(edgeIssue);
  for (const [t, urls] of titles) if (urls.length > 1) for (const u of urls) issues.push({ url: u, check: "duplicate_title", severity: "warning", message: `Title shared with ${urls.length - 1} other page(s): "${t.slice(0, 80)}".` });
  for (const [, urls] of descs) if (urls.length > 1) for (const u of urls) issues.push({ url: u, check: "duplicate_description", severity: "info", message: `Meta description shared with ${urls.length - 1} other page(s).` });
  for (const s of sitemapUrls) {
    const p = pages.get(s);
    if (p && p.status === 200 && !inbound.get(s) && new URL(s).pathname !== "/") issues.push({ url: s, check: "orphan", severity: "warning", message: "In the sitemap but not linked from any crawled page (orphan)." });
  }
  return issues;
}

/** Shortest number of link hops from the home page to each crawled page (pages it cannot reach are absent). */
export function clickDepths(pages: Map<string, PageInfo>, origin: URL): Map<string, number> {
  const norm = (u: string) => normalizeUrl(u, origin)?.url ?? u;
  const home = norm(new URL("/", origin).href);
  const depth = new Map<string, number>();
  if (!pages.has(home)) return depth;
  depth.set(home, 0);
  const queue = [home];
  while (queue.length) {
    const at = queue.shift()!;
    for (const l of pages.get(at)?.links ?? []) {
      const n = norm(l);
      if (!depth.has(n) && pages.has(n)) {
        depth.set(n, depth.get(at)! + 1);
        queue.push(n);
      }
    }
  }
  return depth;
}

/** Answers to the live AI-crawler request that are not edge blocks but still mean the crawler did not get the page. */
const REFUSED_STATUS = new Set([0, 401, 406, 503]);

/**
 * AI crawlers: robots.txt must say what the site's policy says, and an allowed crawler must actually get the page. A CDN
 * or firewall rule (Cloudflare's AI bot blocking, Bot Fight Mode, a WAF rule) can turn them away whatever robots.txt
 * says. The live request comes from this server with the crawler's User-Agent, not from the vendor's addresses, and
 * CDNs turn away requests that claim to be a known crawler from another address (as they should). So an edge block
 * (HTTP 403 or 429, a challenge) here can't be verified from inside the cluster: a warning for answer engines and a
 * note for training crawlers, never an error claiming the crawler is blocked.
 */
export async function checkAiCrawlers(robots: Robots, origin: URL, policy: AiCrawlerPolicy, opts: { homeStatus: number | null; fetchAs?: (url: string, userAgent: string) => Promise<FetchResult>; sleep: (ms: number) => Promise<void>; gap: number }): Promise<Issue[]> {
  const issues: Issue[] = [];
  const robotsUrl = new URL("/robots.txt", origin).href;
  const home = new URL("/", origin).href;
  const allowedByRobots: string[] = [];
  for (const c of AI_CRAWLERS) {
    const want = aiCrawlerAllowed(c, policy);
    const robotsSays = robotsAllows(robots, "/", c.token.toLowerCase());
    if (robotsSays) allowedByRobots.push(c.token);
    if (want !== robotsSays) issues.push({ url: robotsUrl, check: "ai_crawlers", severity: c.purpose === "search" && !robotsSays ? "error" : "warning", message: `robots.txt ${robotsSays ? "allows" : "blocks"} ${c.token} (${c.vendor}, ${c.purpose === "search" ? "AI answers and citations" : "model training"}) but the site policy is to ${want ? "allow" : "block"} it.`, detail: { token: c.token, purpose: c.purpose } });
    if (!want || !robotsSays || !c.userAgent || !opts.fetchAs || opts.homeStatus !== 200) continue;
    await opts.sleep(opts.gap);
    const r = await opts.fetchAs(home, c.userAgent);
    const block = edgeBlock(r);
    if (block) {
      issues.push({ url: home, check: "ai_crawlers", severity: c.purpose === "search" ? "warning" : "info", message: `Can't verify ${c.token} (${c.vendor}) from inside the cluster: requested with its User-Agent from this server, the home page ${block.challenge ? "got a bot challenge" : `got HTTP ${block.status}`}. CDNs turn away requests that claim to be ${c.vendor}'s crawler from other addresses, so the real crawler may still get through. To be sure, check the CDN's AI crawler and bot settings, or its security events for ${c.token}'s own requests.`, detail: { token: c.token, purpose: c.purpose, status: r.status, challenge: block.challenge, verifiable: false } });
    } else if (REFUSED_STATUS.has(r.status)) {
      issues.push({ url: home, check: "ai_crawlers", severity: c.purpose === "search" ? "error" : "warning", message: `${c.token} (${c.vendor}) ${r.status ? `got HTTP ${r.status}` : "was refused"} for the home page, while the audit crawler got 200: a CDN or firewall rule seems to block it even though robots.txt allows it. Check the CDN's AI crawler and bot settings. (Tested with its User-Agent from this server, not from ${c.vendor}'s addresses.)`, detail: { token: c.token, purpose: c.purpose, status: r.status, challenge: false } });
    }
  }
  const exceptions = aiCrawlerExceptions(policy).map((c) => `${c.token} ${policy.overrides![c.token]}`);
  issues.push({ url: robotsUrl, check: "ai_crawlers", severity: "info", message: `AI crawler policy: answer engines ${policy.search}, model training ${policy.training}${exceptions.length ? ` (exceptions: ${exceptions.join(", ")})` : ""}. robots.txt allows ${allowedByRobots.length} of ${AI_CRAWLERS.length} known AI crawlers${allowedByRobots.length ? ` (${allowedByRobots.join(", ")})` : ""}.` });
  return issues;
}

/**
 * The robots.txt served against the one the settings produce now (`expected`). Compared line by line, ignoring line
 * endings and trailing spaces. Something in front of the site may add lines (Cloudflare's managed robots.txt does):
 * then the expected lines are all there in order, and that is only noted.
 */
export function checkServedRobots(served: string, expected: string, robotsUrl: string): Issue[] {
  const lines = (t: string) => t.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim();
  const [got, want] = [lines(served), lines(expected)];
  if (got === want) return [];
  if (got.includes(want)) return [{ url: robotsUrl, check: "robots_txt", severity: "info", message: "robots.txt has lines the site does not write (something in front of the site adds them, for example Cloudflare's managed robots.txt). The site's own rules are all there." }];
  return [{ url: robotsUrl, check: "robots_txt", severity: "warning", message: "robots.txt is not the one the site's settings produce now (Settings → AI & SEO → Robots.txt & AI crawlers): a cached copy (the site lets caches such as Cloudflare keep it for an hour) or a rule in front of the site changed it. If it persists, purge /robots.txt in Tools → Cache." }];
}

/** Crawl (BFS from the sitemap and home page), politely and within limits. */
export async function crawl(fetcher: PageFetcher, origin: URL, opts: { maxPages: number; requestsPerSecond: number; sleep?: (ms: number) => Promise<void>; aiPolicy?: AiCrawlerPolicy; fetchAs?: (url: string, userAgent: string) => Promise<FetchResult>; expectedRobots?: string | null }) {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const gap = Math.ceil(1000 / opts.requestsPerSecond);
  const issues: Issue[] = [];
  const robotsUrl = new URL("/robots.txt", origin).href;
  const robotsRes = await fetcher(robotsUrl);
  let robots: Robots = { groups: [], sitemaps: [] };
  // robots.txt or a sitemap the edge turned away was not checked: it joins the pages' crawler_blocked warning.
  const edge: BlockedUrl[] = [];
  const robotsBlock = robotsRes.status !== 200 ? edgeBlock(robotsRes) : null;
  if (robotsBlock) edge.push({ url: robotsUrl, block: robotsBlock });
  else if (robotsRes.status !== 200) issues.push({ url: robotsUrl, check: "robots_txt", severity: "error", message: `robots.txt not reachable (${robotsRes.error ?? `HTTP ${robotsRes.status}`}).` });
  else {
    robots = parseRobots(robotsRes.body);
    if (!robots.groups.length) issues.push({ url: robotsUrl, check: "robots_txt", severity: "warning", message: "robots.txt has no User-agent groups." });
    if (!robotsAllows(robots, "/", "googlebot")) issues.push({ url: robotsUrl, check: "robots_txt", severity: "error", message: "robots.txt disallows the home page for Googlebot." });
    if (!robots.sitemaps.length) issues.push({ url: robotsUrl, check: "robots_txt", severity: "info", message: "robots.txt advertises no Sitemap." });
    if (opts.expectedRobots) issues.push(...checkServedRobots(robotsRes.body, opts.expectedRobots, robotsUrl));
  }
  const sitemapUrls = new Set<string>();
  const queue = robots.sitemaps.length ? [...robots.sitemaps] : [new URL("/sitemap.xml", origin).href];
  const seenMaps = new Set<string>();
  while (queue.length && seenMaps.size < 20) {
    const sm = queue.shift()!;
    if (seenMaps.has(sm)) continue;
    seenMaps.add(sm);
    await sleep(gap);
    const res = await fetcher(sm);
    if (res.status !== 200) {
      const block = edgeBlock(res);
      if (block) edge.push({ url: sm, block });
      else issues.push({ url: sm, check: "sitemap", severity: "error", message: `Sitemap not reachable (${res.error ?? `HTTP ${res.status}`}).` });
      continue;
    }
    const parsed = parseSitemap(res.body);
    queue.push(...parsed.sitemaps);
    for (const u of parsed.urls) {
      const n = normalizeUrl(u, origin);
      if (!n || !n.internal || !u.startsWith("https://")) issues.push({ url: u, check: "sitemap_url", severity: "error", message: "Sitemap URL is not an absolute https URL on this site." });
      else if (n.url !== u.replace(/\/$/, "") && n.url !== u) issues.push({ url: u, check: "sitemap_url", severity: "warning", message: `Sitemap URL is not in canonical form (${n.url}).` });
      if (n?.internal) sitemapUrls.add(n.url);
    }
  }
  const pages = new Map<string, PageInfo>();
  const todo = [new URL("/", origin).href, ...sitemapUrls];
  const queued = new Set(todo.map((u) => normalizeUrl(u, origin)!.url));
  while (todo.length && pages.size < opts.maxPages) {
    const url = todo.shift()!;
    const n = normalizeUrl(url, origin)!;
    if (PRIVATE.test(n.path) || !robotsAllows(robots, n.path)) continue;
    await sleep(gap);
    const page = parsePage(await fetcher(n.url), origin);
    pages.set(n.url, page);
    for (const l of page.links) {
      const ln = normalizeUrl(l, origin);
      if (ln && !queued.has(ln.url) && !PRIVATE.test(ln.path) && !/\.(png|jpe?g|webp|avif|gif|svg|pdf|xml|txt|ico|css|js)$/i.test(ln.path)) {
        queued.add(ln.url);
        todo.push(ln.url);
      }
    }
  }
  issues.push(...checkPages(pages, sitemapUrls, origin, edge));
  if (robotsRes.status === 200) {
    const homeStatus = pages.get(normalizeUrl(new URL("/", origin).href, origin)!.url)?.status ?? null;
    issues.push(...(await checkAiCrawlers(robots, origin, opts.aiPolicy ?? aiCrawlerPolicy(), { homeStatus, fetchAs: opts.fetchAs, sleep, gap })));
  }
  return { issues, pages, sitemapUrls, truncated: todo.length > 0 };
}

// --- Optional Google services -------------------------------------------------------------------------------------

async function urlInspection(ctx: RunContext, urls: string[]): Promise<Issue[]> {
  const s = ctx.settings;
  if (!s.google.urlInspection.enabled || !s.google.gscProperty) return [];
  const sa = readServiceAccount(ctx.deps.env);
  if (!sa) return [];
  const [used] = rowsOf<{ n: number }>(await ctx.db.execute(sql`select count(*)::int as n from seo_technical_issues i join seo_technical_scans t on t.id = i.scan_id where i.check_key = 'url_inspection' and t.started_at > now() - interval '1 day'`));
  const budget = Math.max(0, Math.min(s.google.urlInspection.dailyLimit, 2000) - Number(used?.n ?? 0));
  const out: Issue[] = [];
  const api = { sa, scope: SCOPES.searchConsole, provider: "url_inspection" as const, stats: ctx.stats, maxRequests: ctx.stats.apiRequests + budget, fetchImpl: ctx.deps.fetchImpl, sleep: ctx.deps.sleep };
  for (const url of urls.slice(0, budget)) {
    try {
      const r = await googleJson<{ inspectionResult?: { indexStatusResult?: Record<string, string> } }>(api, "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", { inspectionUrl: url, siteUrl: s.google.gscProperty });
      const st = r.inspectionResult?.indexStatusResult ?? {};
      const notIndexed = st.verdict && st.verdict !== "PASS";
      const canonMismatch = st.googleCanonical && st.userCanonical && st.googleCanonical !== st.userCanonical;
      out.push({ url, check: "url_inspection", severity: notIndexed || canonMismatch ? "warning" : "info", message: `Google's last-known state: ${st.coverageState ?? st.verdict ?? "unknown"}${canonMismatch ? `; Google chose canonical ${st.googleCanonical}` : ""}. Not a live indexing guarantee.`, detail: { verdict: st.verdict, coverageState: st.coverageState, robotsTxtState: st.robotsTxtState, indexingState: st.indexingState, lastCrawlTime: st.lastCrawlTime, googleCanonical: st.googleCanonical, userCanonical: st.userCanonical } });
    } catch (e) {
      out.push({ url, check: "url_inspection", severity: "info", message: `URL Inspection failed: ${(e as Error).message}`.slice(0, 300) });
      if ((e as { code?: string }).code === "auth" || (e as { code?: string }).code === "quota") break;
    }
  }
  return out;
}

async function pageSpeed(ctx: RunContext, urls: string[]): Promise<Issue[]> {
  const key = (ctx.deps.env ?? process.env).PAGESPEED_API_KEY?.trim();
  if (!ctx.settings.google.pageSpeed.enabled || !key) return [];
  const out: Issue[] = [];
  const fetchImpl = ctx.deps.fetchImpl ?? fetch;
  for (const url of urls.slice(0, 5)) {
    try {
      const res = await fetchImpl(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${new URLSearchParams({ url, strategy: "mobile", category: "performance", key })}`, { signal: AbortSignal.timeout(60_000) });
      ctx.stats.apiRequests++;
      if (!res.ok) {
        out.push({ url, check: "pagespeed", severity: "info", message: `PageSpeed Insights HTTP ${res.status}.` });
        continue;
      }
      const d = (await res.json()) as { loadingExperience?: { overall_category?: string; metrics?: Record<string, { category?: string; percentile?: number }> }; lighthouseResult?: { categories?: { performance?: { score?: number } } } };
      const field = d.loadingExperience?.metrics ?? {};
      const slow = Object.entries(field).filter(([, m]) => m.category === "SLOW").map(([k]) => k);
      out.push({ url, check: "pagespeed", severity: slow.length ? "warning" : "info", message: `CrUX field data: ${d.loadingExperience?.overall_category ?? "not enough real-user data"}${slow.length ? ` (slow: ${slow.join(", ")})` : ""}; Lighthouse lab score ${Math.round((d.lighthouseResult?.categories?.performance?.score ?? 0) * 100)}.`, detail: { field, lab: d.lighthouseResult?.categories?.performance?.score ?? null } });
    } catch {
      out.push({ url, check: "pagespeed", severity: "info", message: "PageSpeed Insights request failed." });
    }
  }
  return out;
}

// --- Job ----------------------------------------------------------------------------------------------------------

/**
 * `fetchAs` requests a URL with another User-Agent (AI-crawler access check); with a test `fetcher` and no `fetchAs`,
 * that live check is skipped. `expectedRobots`: the robots.txt the site should serve (default: what /robots.txt
 * serves for this origin now; with a test `fetcher`, not checked).
 */
export type TechDeps = { fetcher?: PageFetcher; fetchAs?: (url: string, userAgent: string) => Promise<FetchResult>; expectedRobots?: string | null };

/**
 * A scan still `running` after this many hours was cut off: the pod was replaced or killed mid-crawl, so neither the
 * success nor the failure update ran. The longest crawl the settings allow (5,000 pages at 0.1 request/s) takes under
 * 14 hours. Without this, the cut-off scan stays the "latest scan" with 0 pages until the next one starts.
 */
export const STALE_SCAN_HOURS = 24;

function isStaleRunning(status: unknown, startedAt: unknown, now = Date.now()) {
  return status === "running" && now - new Date(String(startedAt)).getTime() > STALE_SCAN_HOURS * 3_600_000;
}

export async function runTechnicalScan(ctx: RunContext, deps: TechDeps = {}): Promise<RunOutcome> {
  const db = ctx.db;
  const origin = siteOrigin(ctx.deps.env ?? process.env);
  const c = ctx.settings.crawler;
  const fetchOpts = { timeoutMs: c.timeoutMs, maxBytes: c.maxBytes, maxRedirects: c.maxRedirects };
  const fetcher = deps.fetcher ?? safeFetcher(origin, fetchOpts);
  const fetchAs = deps.fetchAs ?? (deps.fetcher ? undefined : (url: string, userAgent: string) => safeFetcher(origin, fetchOpts, { "User-Agent": userAgent })(url));
  await db.execute(sql`update seo_technical_scans set status = 'interrupted', finished_at = now() where status = 'running' and started_at < now() - make_interval(hours => ${STALE_SCAN_HOURS})`);
  const [scan] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_technical_scans (status) values ('running') returning id`));
  try {
    const expectedRobots = deps.expectedRobots !== undefined ? deps.expectedRobots : deps.fetcher ? null : await servedRobotsTxt(isIndexableHost(origin.host));
    const r = await crawl(fetcher, origin, { maxPages: c.maxPages, requestsPerSecond: c.requestsPerSecond, sleep: ctx.deps.sleep, fetchAs, aiPolicy: await effectiveAiCrawlerPolicy(), expectedRobots });
    const top = rowsOf<{ page: string }>(await db.execute(sql`select page from seo_gsc_page_daily where date > current_date - 28 and search_type = 'web' group by page order by sum(clicks) desc limit 50`)).map((p) => p.page);
    const extra = [...(await urlInspection(ctx, top)), ...(await pageSpeed(ctx, top))];
    // KAN-221 (D-426): canonical loops, chains and redirects, and malformed JSON-LD, each with the exact page and fix.
    const { indexingAuditIssues } = await import("../indexing/audit");
    const issues = [...r.issues, ...indexingAuditIssues(r.pages, origin), ...extra];
    await saveIssues(db, scan!.id, issues);
    const summary = { pages: r.pages.size, sitemapUrls: r.sitemapUrls.size, truncated: r.truncated, bySeverity: Object.fromEntries(["error", "warning", "info"].map((s) => [s, issues.filter((i) => i.severity === s).length])) };
    await db.execute(sql`update seo_technical_scans set status = 'succeeded', finished_at = now(), pages_crawled = ${r.pages.size}, summary = ${JSON.stringify(summary)}::jsonb where id = ${scan!.id}`);
    return { status: r.truncated ? "partial" : "succeeded", rows: issues.length, detail: { scanId: scan!.id, ...summary } };
  } catch (e) {
    await db.execute(sql`update seo_technical_scans set status = 'failed', finished_at = now() where id = ${scan!.id}`);
    throw e;
  }
}

async function saveIssues(db: Db, scanId: string, issues: Issue[]) {
  for (let i = 0; i < issues.length; i += 200) {
    const chunk = issues.slice(i, i + 200);
    await db.execute(sql`insert into seo_technical_issues (scan_id, url, check_key, severity, message, detail) values ${sql.join(chunk.map((x) => sql`(${scanId}, ${x.url.slice(0, 2000)}, ${x.check}, ${x.severity}, ${x.message.slice(0, 1000)}, ${JSON.stringify(x.detail ?? {})}::jsonb)`), sql`, `)}`);
  }
}

export async function latestScan(opts: { severity?: string; check?: string; limit?: number; offset?: number } = {}) {
  const db = await getDb();
  const [scan] = rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_technical_scans order by started_at desc limit 1`));
  if (!scan) return null;
  const parts = [sql`scan_id = ${scan.id}`];
  if (opts.severity && ["error", "warning", "info"].includes(opts.severity)) parts.push(sql`severity = ${opts.severity}`);
  if (opts.check && /^[a-z_]{1,40}$/.test(opts.check)) parts.push(sql`check_key = ${opts.check}`);
  const issues = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select url, check_key, severity, message, detail, count(*) over ()::int as total from seo_technical_issues where ${sql.join(parts, sql` and `)}
      order by case severity when 'error' then 0 when 'warning' then 1 else 2 end, check_key, url limit ${Math.min(500, opts.limit ?? 200)} offset ${opts.offset ?? 0}`),
  );
  const byCheck = rowsOf<{ check_key: string; severity: string; n: number }>(await db.execute(sql`select check_key, severity, count(*)::int as n from seo_technical_issues where scan_id = ${scan.id} group by 1, 2 order by 3 desc`));
  return {
    scan: { id: String(scan.id), status: isStaleRunning(scan.status, scan.started_at) ? "interrupted" : String(scan.status), startedAt: new Date(String(scan.started_at)).toISOString(), finishedAt: scan.finished_at ? new Date(String(scan.finished_at)).toISOString() : null, pagesCrawled: Number(scan.pages_crawled), summary: scan.summary },
    total: Number(issues[0]?.total ?? 0),
    byCheck: byCheck.map((b) => ({ check: b.check_key, severity: b.severity, count: Number(b.n) })),
    issues: issues.map((i) => ({ url: String(i.url), check: String(i.check_key), severity: String(i.severity), message: String(i.message), detail: i.detail })),
  };
}
