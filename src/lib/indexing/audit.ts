import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { redirectManagerHref } from "../redirect-manager";
import { allowedHosts, type FetchResult, type PageFetcher } from "../seo-intel/crawler";
import { normalizeUrl } from "../seo-intel/urls";
import type { Issue, PageInfo } from "../seo-intel/technical";

/**
 * KAN-221 (D-426): the indexing audit. It reuses the weekly technical SEO audit's crawl (seo-intel/technical.ts: own
 * origin only through the guarded fetcher, robots.txt and private paths respected, at the crawler settings' rate of
 * 0.1–5 requests a second, default 1, and at most its page limit) and adds what the ticket asks the report to name:
 * canonical loops, chains and canonicals that redirect, and malformed JSON-LD. Every finding carries the exact page and
 * the fix; broken links (the audit's `broken_link`) get theirs here too. Findings are stored with the scan, so crawl
 * history is kept with every scan (seo_technical_scans / seo_technical_issues).
 */
export const REPORT_CHECKS = ["broken_link", "status_code", "canonical", "canonical_loop", "canonical_chain", "canonical_redirect", "structured_data", "json_ld", "faq_schema", "custom_schema", "indexability", "redirect_chain", "sitemap_redirect", "sitemap_url"] as const;

const MAX_HOPS = 10;
const pathOf = (u: string) => {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
};

/** Canonical loops (A → B → A), chains (A → B → C) and canonicals pointing at a URL that redirects. */
export function canonicalFindings(pages: Map<string, PageInfo>, origin: URL): Issue[] {
  const norm = (u: string) => normalizeUrl(u, origin)?.url ?? u;
  const edge = new Map<string, string>();
  for (const [key, p] of pages) {
    if (p.status !== 200 || !p.html || !p.canonical || p.blocked) continue;
    // A page reached through a redirect carries the canonical of the page it landed on.
    const from = norm(p.redirects.length && p.finalUrl ? p.finalUrl : key);
    const to = norm(p.canonical);
    if (to !== from) edge.set(from, to);
  }
  const issues: Issue[] = [];
  const loopsSeen = new Set<string>();
  for (const start of edge.keys()) {
    const path = [start];
    let at = start;
    let loop: string[] | null = null;
    for (let i = 0; i < MAX_HOPS && edge.has(at); i++) {
      at = edge.get(at)!;
      const idx = path.indexOf(at);
      if (idx >= 0) {
        loop = path.slice(idx);
        break;
      }
      path.push(at);
    }
    if (loop) {
      const key = [...loop].sort().join(" ");
      if (loopsSeen.has(key)) continue;
      loopsSeen.add(key);
      const cycle = [...loop, loop[0]!].map(pathOf).join(" → ");
      for (const member of [...loop].sort()) {
        issues.push({
          url: member,
          check: "canonical_loop",
          severity: "error",
          message: `Canonical loop: ${cycle}. Search engines cannot tell which page to index.`,
          detail: { page: pathOf(member), loop: loop.map(pathOf), fix: `Choose the one page to index; set its canonical to itself and point the other page(s) of the loop (${loop.filter((m) => m !== member).map(pathOf).join(", ") || pathOf(member)}) at it. In the post editor: SEO → Canonical URL override (empty means the page itself).` },
        });
      }
      continue;
    }
    if (path.length > 2) {
      const last = path[path.length - 1]!;
      const lastPage = pages.get(last);
      // When the end of the chain itself redirects, the page to point at is where it lands.
      const final = lastPage?.redirects.length && lastPage.finalUrl ? norm(lastPage.finalUrl) : last;
      issues.push({
        url: start,
        check: "canonical_chain",
        severity: "warning",
        message: `Canonical chain: ${path.map(pathOf).join(" → ")}. Search engines may ignore a canonical that points at a page with another canonical.`,
        detail: { page: pathOf(start), chain: path.map(pathOf), fix: `Point the canonical of ${pathOf(start)} straight at ${final} (post editor: SEO → Canonical URL override).` },
      });
    }
  }
  for (const [key, p] of pages) {
    if (p.status !== 200 || !p.html || !p.canonical || p.blocked) continue;
    const target = pages.get(norm(p.canonical));
    if (!target || !target.redirects.length || norm(target.finalUrl) === norm(key)) continue;
    issues.push({
      url: norm(key),
      check: "canonical_redirect",
      severity: "warning",
      message: `Canonical points to ${pathOf(p.canonical)}, which redirects to ${pathOf(target.finalUrl)}.`,
      detail: { page: pathOf(key), canonical: pathOf(p.canonical), finalUrl: pathOf(target.finalUrl), fix: `Set the canonical of ${pathOf(key)} to the final URL ${pathOf(target.finalUrl)} (post editor: SEO → Canonical URL override).` },
    });
  }
  return issues;
}

/** Malformed JSON-LD blocks (invalid JSON, no schema.org @context, items without @type), one finding per page. */
export function structuredDataFindings(pages: Map<string, PageInfo>, origin: URL): Issue[] {
  const issues: Issue[] = [];
  for (const [key, p] of pages) {
    if (!p.ldErrors?.length || p.status !== 200) continue;
    const list = p.ldErrors.map((e) => `block ${e.block}: ${e.problem}`);
    issues.push({
      url: normalizeUrl(key, origin)?.url ?? key,
      check: "structured_data",
      severity: "error",
      message: `Malformed structured data (JSON-LD): ${list.join("; ")}.`,
      detail: {
        page: pathOf(key),
        blocks: p.ldErrors,
        fix: `Fix the JSON-LD on ${pathOf(key)}: ${p.ldErrors.map((e) => `block ${e.block}: ${fixFor(e.problem)}`).join("; ")}. Custom JSON-LD is in the post editor (SEO → Custom structured data (JSON-LD)); the site's own blocks come from the code (src/lib/seo/jsonld.ts).`,
      },
    });
  }
  return issues;
}

function fixFor(problem: string): string {
  if (problem.startsWith("not valid JSON")) return "make it valid JSON (check quotes, commas and brackets)";
  if (problem.includes("@context")) return 'add "@context": "https://schema.org"';
  if (problem.includes("@type")) return 'give every item a schema.org "@type"';
  return problem;
}

/** Everything the indexing audit adds to a technical scan. */
export function indexingAuditIssues(pages: Map<string, PageInfo>, origin: URL): Issue[] {
  return [...canonicalFindings(pages, origin), ...structuredDataFindings(pages, origin)];
}

export type ReportRow = { page: string; url: string; check: string; severity: string; problem: string; fix: string; fixHref: string | null };

const FIX: Record<string, (i: Issue) => { fix: string; href?: string | null }> = {
  broken_link: (i) => {
    const target = String((i.detail as { target?: string } | undefined)?.target ?? i.message.replace(/^Links to (\S+).*$/, "$1"));
    return { fix: `Edit ${pathOf(i.url)}: replace or remove the link to ${target}, or add a redirect from ${target} to the page that replaced it.`, href: redirectManagerHref({ from: target }) };
  },
  status_code: (i) => ({ fix: `${pathOf(i.url)} answers an error. Publish it again, or redirect it (Admin → Redirects) and update the links to it.`, href: redirectManagerHref({ from: pathOf(i.url) }) }),
  canonical: (i) => ({ fix: /answers HTTP/.test(i.message) ? `The canonical of ${pathOf(i.url)} points at a page that does not answer 200: point it at a live page (post editor: SEO → Canonical URL override).` : /No canonical/.test(i.message) ? `Give ${pathOf(i.url)} a canonical link (the site adds one to every page it renders; check the page's template).` : `Check that ${pathOf(i.url)} should name another page as canonical; if not, clear its Canonical URL.` }),
  json_ld: (i) => ({ fix: `Fix the JSON-LD on ${pathOf(i.url)} (see the structured data finding for the block).` }),
  faq_schema: (i) => ({ fix: `Make the FAQ JSON-LD on ${pathOf(i.url)} match the questions and answers shown on the page.` }),
  custom_schema: (i) => ({ fix: `Correct the custom JSON-LD of ${pathOf(i.url)} (post editor: SEO → Custom structured data (JSON-LD)).` }),
  indexability: (i) => ({ fix: /sitemap/.test(i.message) ? `Either remove noindex from ${pathOf(i.url)} or keep it out of the sitemap (a noindex post is left out automatically; check the page's template).` : `Remove either the noindex or the canonical to another URL on ${pathOf(i.url)}.` }),
  redirect_chain: (i) => ({ fix: `Make the first redirect of ${pathOf(i.url)} go straight to the final URL (Admin → Redirects), and update links to point at the final URL.`, href: redirectManagerHref({ from: pathOf(i.url) }) }),
  sitemap_redirect: (i) => ({ fix: `List the final URL in the sitemap instead of ${pathOf(i.url)} (the sitemap is built from published posts and pages; check redirects in Admin → Redirects).` }),
  sitemap_url: (i) => ({ fix: `The sitemap lists ${i.url}, which is not a canonical https URL of this site; check the page's path and SITE_URL.` }),
};

/** Report rows (page, problem, fix) for the audit's findings that bear on indexing. */
export function auditReport(issues: Issue[]): ReportRow[] {
  const rows: ReportRow[] = [];
  for (const i of issues) {
    if (!(REPORT_CHECKS as readonly string[]).includes(i.check)) continue;
    const d = (i.detail ?? {}) as { fix?: string };
    const f = d.fix ? { fix: d.fix, href: null } : FIX[i.check]?.(i);
    rows.push({ page: pathOf(i.url), url: i.url, check: i.check, severity: i.severity, problem: i.message, fix: f?.fix ?? "", fixHref: f?.href ?? null });
  }
  const order = { error: 0, warning: 1, info: 2 } as Record<string, number>;
  return rows.sort((a, b) => (order[a.severity] ?? 3) - (order[b.severity] ?? 3) || a.check.localeCompare(b.check) || a.page.localeCompare(b.page));
}

/** The indexing report of the latest successful technical scan (null before the first). */
export async function latestIndexingAudit(db?: Db): Promise<{ scanId: string; finishedAt: string | null; pages: number; rows: ReportRow[] } | null> {
  const d = db ?? (await getDb());
  const [scan] = rowsOf<{ id: string; finished_at: string | null; pages_crawled: number }>(await d.execute(sql`select id, finished_at, pages_crawled from seo_technical_scans where status = 'succeeded' order by started_at desc limit 1`));
  if (!scan) return null;
  const checks = `{${REPORT_CHECKS.join(",")}}`;
  const issues = rowsOf<{ url: string; check_key: string; severity: string; message: string; detail: unknown }>(
    await d.execute(sql`select url, check_key, severity, message, detail from seo_technical_issues where scan_id = ${scan.id} and check_key = any(${checks}::text[]) limit 1000`),
  ).map((r) => ({ url: r.url, check: r.check_key, severity: r.severity as Issue["severity"], message: r.message, detail: (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail) as Record<string, unknown> }));
  return { scanId: String(scan.id), finishedAt: scan.finished_at ? new Date(String(scan.finished_at)).toISOString() : null, pages: Number(scan.pages_crawled), rows: auditReport(issues) };
}

/**
 * Only the site's authorised origin (apex and www) is ever requested: any other host is refused without a request.
 * The production fetcher (safeFetcher) enforces the same allowlist with guarded DNS; this wrapper makes the rule hold
 * for any fetcher the audit is given, and records refusals.
 */
export function authorisedFetcher(fetcher: PageFetcher, origin: URL, refused: string[] = []): PageFetcher {
  const hosts = allowedHosts(origin);
  return async (url: string): Promise<FetchResult> => {
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      host = "";
    }
    if (!hosts.has(host)) {
      refused.push(url);
      return { url, finalUrl: url, status: 0, headers: {}, body: "", redirects: [], truncated: false, error: "Not an authorised origin: not requested." };
    }
    return fetcher(url);
  };
}
