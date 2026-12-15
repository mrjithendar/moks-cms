import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { CallbackError } from "../seo-agent/callbacks";
import { DataForSeoError, DfsBudgetLedger, DfsClient, dfsCredentials, EST } from "../seo-intel/dataforseo";
import { getSeoSettings } from "../seo-intel/settings";
import { getResearchSettings } from "./research";

/**
 * Web research (D-191): the Editorial Researcher searches Google instead of reading only a fixed list of documentation
 * sites. Owner decision 2026-12-13 (KAN-13): search through DataForSEO's SERP API (already set up; every search counts
 * against the DataForSEO monthly budget), read any search result through the guarded fetcher, and count only official
 * sources towards the research minimum.
 *
 * - `web_search` (POST /editorial/research/web-search): one live Google search (organic results). Since 2026-12
 *   DataForSEO can return Google's redirect links (`google.com/goto?url=…`) instead of pages: they are followed to the
 *   page (resolveRedirectLink), and a search left with fewer than three results also asks Bing (DataForSEO's Bing SERP).
 *   The hosts of its results may be fetched by this run (fetchDocs with the run id), nothing else is opened.
 * - `official_site` (POST /editorial/research/official-site): the official site of a vendor or project, confirmed by
 *   Google and Bing: the first candidate in their top five for its name that both show, skipping sites that are never
 *   anyone's official site (Wikipedia, social media, code hosting, Q&A); one engine alone when the other has nothing.
 *   The confirmed site (registrable domain, e.g. openai.com) is recorded for the run.
 * - Each search is a `seo_sync_jobs` row (job type `dataforseo_research`, correlation id = the flow run id) holding the
 *   query, the results and the cost: the run's audit trail, its fetchable hosts, its official sites and its spend.
 *
 * Off until the owner switches it on (Editorial → Editorial Settings → Writing → Research → Research checks → Search the web). The optional
 * searches-per-run cap is the owner's; empty means no cap beyond the DataForSEO monthly budget.
 */

export const RESEARCH_JOB_TYPE = "dataforseo_research";
/** Organic results kept per search. */
const DEPTH = 10;

/** Sites that are never the official site of a vendor or project, whatever Google ranks first for its name. */
export const NEVER_OFFICIAL = ["wikipedia.org", "wikimedia.org", "youtube.com", "reddit.com", "x.com", "twitter.com", "facebook.com", "instagram.com", "linkedin.com", "medium.com", "substack.com", "github.com", "gitlab.com", "stackoverflow.com", "stackexchange.com", "quora.com", "crunchbase.com"] as const;

/** Two-label public suffixes under a country code (co.uk, com.au, …): the site is the label before them. */
const SECOND_LEVEL = /^(?:co|com|org|net|gov|ac|edu)\.[a-z]{2}$/;

/** A hostname without "www." and a trailing dot, lowercased; null for anything that is not a URL with a host. */
export function hostOf(url: string): string | null {
  try {
    const h = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
    return h ? h.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/**
 * The site a host belongs to (its registrable domain): developers.openai.com → openai.com, docs.aws.amazon.com →
 * amazon.com, www.gov.uk-style hosts keep three labels. One site counts once however many of its hosts were read.
 */
export function siteOf(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "").split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  return SECOND_LEVEL.test(lastTwo) ? labels.slice(-3).join(".") : lastTwo;
}

const onSite = (host: string, site: string) => host === site || host.endsWith(`.${site}`);
const neverOfficial = (host: string) => NEVER_OFFICIAL.some((s) => onSite(host, s));

export type SearchResult = { position: number; url: string; domain: string; title: string; description: string };
type OrganicItem = { type: string; rank_group?: number; domain?: string; url?: string; title?: string; description?: string };

/** The organic results of a SERP, https only; Google's own pages (unresolved redirect links) are never a result. */
export function organicResults(items: OrganicItem[] | null | undefined): SearchResult[] {
  return (items ?? [])
    .filter((i) => i.type === "organic" && i.url?.startsWith("https://") && hostOf(i.url) && !isGoogle(hostOf(i.url)!))
    .slice(0, DEPTH)
    .map((i) => ({ position: i.rank_group ?? 0, url: i.url!, domain: hostOf(i.url!)!, title: (i.title ?? "").slice(0, 200), description: (i.description ?? "").slice(0, 400) }));
}

const isGoogle = (host: string) => /^(?:www\.)?google\.[a-z.]+$/.test(host);
const isRedirectLink = (url: string) => {
  try {
    const u = new URL(url);
    return isGoogle(u.hostname.toLowerCase()) && (u.pathname === "/goto" || u.pathname === "/url");
  } catch {
    return false;
  }
};

/**
 * Since 2026-12 DataForSEO's Google organic items can carry Google's redirect link (`https://google.com/goto?url=…`,
 * domain google.com) instead of the page: the page is where that link redirects. Follow it (manual redirects, Google's
 * hosts only, at most 3 hops, 5 s); a link that does not lead off Google is dropped.
 */
export async function resolveRedirectLink(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!isRedirectLink(url)) return url;
  let current = url;
  for (let hop = 0; hop < 3; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(current, { redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (compatible; jithendar-research)" }, signal: AbortSignal.timeout(5_000) });
    } catch {
      return null;
    }
    const loc = res.headers.get("location");
    if (!loc) return null;
    const next = new URL(loc, current);
    if (next.protocol !== "https:" && next.protocol !== "http:") return null;
    if (!isGoogle(next.hostname.toLowerCase())) return next.protocol === "https:" ? next.href : null;
    current = next.href;
  }
  return null;
}

/** Organic items with Google's redirect links replaced by the pages they lead to (in parallel; unresolved ones dropped). */
async function resolvedItems(items: OrganicItem[] | null | undefined, fetchImpl?: typeof fetch): Promise<OrganicItem[]> {
  const organic = (items ?? []).filter((i) => i.type === "organic" && i.url).slice(0, DEPTH);
  const urls = await Promise.all(organic.map((i) => resolveRedirectLink(i.url!, fetchImpl)));
  return organic.flatMap((i, k) => (urls[k] ? [{ ...i, url: urls[k]!, domain: hostOf(urls[k]!) ?? i.domain }] : []));
}

/** Fewer usable Google results than this and the search also asks Bing (DataForSEO's Bing SERP, same cost). */
const MIN_RESULTS = 3;

/** The official site among a name's results: the first result whose site can be anyone's official site. */
export function officialFrom(results: SearchResult[]): SearchResult | null {
  return results.find((r) => !neverOfficial(r.domain)) ?? null;
}

/**
 * Whether a result is about the name at all: its title, description or address contains the name's first word
 * (letters and digits only, case ignored). 2026-12-14: "KWOK" was confirmed as american-pinball.com ("News – American
 * Pinball"), a shop both engines rank for the bare word. An empty name checks nothing.
 */
export function mentions(r: SearchResult, name: string): boolean {
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const word = norm(name.trim().split(/\s+/)[0] ?? "");
  if (!word) return true;
  return [r.title, r.description, r.url, r.domain].some((t) => norm(t ?? "").includes(word));
}

/** How many of each engine's top results are compared when confirming an official site. */
const OFFICIAL_TOP = 5;

/**
 * A vendor's official site from two engines: the first candidate (in either engine's top results, skipping sites that
 * are never official) whose site both engines show. When only one engine has usable results, its first candidate.
 */
export function officialFromBoth(google: SearchResult[], bing: SearchResult[], name = ""): SearchResult | null {
  const usable = (rs: SearchResult[]) => rs.filter((r) => !neverOfficial(r.domain));
  const top = (rs: SearchResult[]) => usable(rs).filter((r) => mentions(r, name)).slice(0, OFFICIAL_TOP);
  const g = top(google);
  const b = top(bing);
  // One engine with no usable results at all: the other's first candidate (that is about the name).
  if (!usable(google).length || !usable(bing).length) return g[0] ?? b[0] ?? null;
  const gSites = new Set(g.map((r) => siteOf(r.domain)));
  return b.find((r) => gSites.has(siteOf(r.domain))) ?? null;
}

type JobDetail = { kind?: string; query?: string; results?: { url: string; domain: string }[]; officialSite?: string | null; costUsd?: number };

async function runJobs(db: Db, runId: string): Promise<JobDetail[]> {
  return rowsOf<{ detail: JobDetail }>(await db.execute(sql`select detail from seo_sync_jobs where job_type = ${RESEARCH_JOB_TYPE} and correlation_id = ${runId} and status = 'succeeded'`)).map((r) =>
    typeof r.detail === "string" ? (JSON.parse(r.detail) as JobDetail) : r.detail,
  );
}

/** What one run found on the web: the hosts of its search results (fetchable by the run) and its confirmed official sites. */
export async function runWebFindings(runId: string, db?: Db): Promise<{ hosts: string[]; officialSites: string[] }> {
  db ??= await getDb();
  const jobs = await runJobs(db, runId);
  const hosts = new Set<string>();
  const sites = new Set<string>();
  for (const j of jobs) {
    for (const r of j.results ?? []) if (r.domain) hosts.add(r.domain);
    if (j.officialSite) sites.add(j.officialSite);
  }
  for (const s of sites) hosts.add(s); // the official site itself may be read, not only the result page Google showed
  return { hosts: [...hosts], officialSites: [...sites] };
}

/**
 * D-303: the hosts of the sources the run's calendar items were created from (a news item's article), which the
 * researcher may fetch in that run even when they are not documentation sites. https URLs only; this site's paths are
 * left out. The run is found by its id (or the correlation id of the flow it belongs to).
 */
export async function runTopicSourceHosts(runId: string, db?: Db): Promise<string[]> {
  db ??= await getDb();
  const rows = rowsOf<{ sources: unknown }>(
    await db.execute(sql`
      select c.brief -> 'sources' as sources
      from seo_editorial_calendar c
      where c.id::text in (
        select unnest(r.calendar_ids) from seo_flow_runs r
        where r.run_id::text = ${runId} or r.correlation_id::text = ${runId})`),
  );
  const hosts = new Set<string>();
  for (const row of rows) {
    const list = typeof row.sources === "string" ? (JSON.parse(row.sources) as unknown) : row.sources;
    for (const src of Array.isArray(list) ? list : []) {
      const url = typeof (src as { url?: unknown })?.url === "string" ? (src as { url: string }).url : "";
      if (!url.startsWith("https://")) continue;
      const h = hostOf(url);
      if (h && h.includes(".") && !/^[\d.]+$/.test(h) && !h.includes(":")) hosts.add(h);
    }
  }
  return [...hosts];
}

const searchBody = z.object({ runId: z.string().min(1).max(80), query: z.string().trim().min(2).max(200) });
const officialBody = z.object({ runId: z.string().min(1).max(80), name: z.string().trim().min(2).max(100) });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const p = schema.safeParse(body ?? {});
  if (!p.success) throw new CallbackError(`Invalid request: ${p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  return p.data;
}

/** `fetchImpl` reaches DataForSEO; `redirectFetch` follows Google's redirect links (tests stub both). */
export type WebResearchDeps = { db?: Db; env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; redirectFetch?: typeof fetch; now?: Date };

/** One live search for a run (Google, and Bing when needed), recorded as its job row; refused with the reason a person can fix. */
async function search(runId: string, query: string, kind: "search" | "official", deps: WebResearchDeps): Promise<{ results: SearchResult[]; google: SearchResult[]; bing: SearchResult[]; costUsd: number; db: Db; record: (extra: Record<string, unknown>) => Promise<void> }> {
  const rules = await getResearchSettings();
  if (!rules.webSearch) throw new CallbackError("Web search is off (Editorial → Editorial Settings → Writing → Research → Research checks → Search the web).", 409, "disabled");
  const s = (await getSeoSettings()).dataforseo;
  if (!s.enabled) throw new CallbackError("DataForSEO is switched off (Settings → Integrations → DataForSEO), so the web cannot be searched.", 409, "disabled");
  const creds = dfsCredentials(deps.env);
  if (!creds) throw new CallbackError("DataForSEO credentials are not configured (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD).", 409, "not_configured");
  const db = deps.db ?? (await getDb());
  const now = deps.now ?? new Date();
  if (rules.webSearchMaxPerRun !== null) {
    const [n] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_sync_jobs where job_type = ${RESEARCH_JOB_TYPE} and correlation_id = ${runId}`));
    if (Number(n?.n ?? 0) >= rules.webSearchMaxPerRun) throw new CallbackError(`This research already made ${rules.webSearchMaxPerRun} web searches, your limit per run (Research checks → Web searches per research).`, 429, "limit");
  }
  const ledger = new DfsBudgetLedger(db, s.monthlyBudgetUsd, `${RESEARCH_JOB_TYPE}:${runId}`, now);
  const c = new DfsClient(creds, await ledger.left(), deps.fetchImpl, ledger);
  let results: SearchResult[] = [];
  const write = async (status: string, error: string | null, extra: Record<string, unknown>) =>
    db
      .execute(
        sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, api_requests, error, correlation_id, actor, detail)
          values (${RESEARCH_JOB_TYPE}, 'flow', ${status}, ${now.toISOString()}::timestamptz, now(), ${results.length}, ${c.requests}, ${error}, ${runId}, 'content_research_agent_flow',
            ${JSON.stringify({ via: "content_research_agent_flow", kind, query, results: results.map((r) => ({ position: r.position, url: r.url, domain: r.domain, title: r.title })), costUsd: Math.round(c.spent * 1e5) / 1e5, requests: c.requests, ...extra })}::jsonb)`,
      )
      .then(() => undefined)
      .catch((err) => log.warn("web research job row not written", { operation: RESEARCH_JOB_TYPE, err }))
      .then(() => ledger.release(c.spent)); // the spend is on the job row now (D-340)
  let engine = "google";
  let google: SearchResult[] = [];
  let bing: SearchResult[] = [];
  try {
    const payload = { keyword: query, location_code: s.locationCode, language_code: s.languageCode, depth: DEPTH };
    const result = await c.post<{ items?: OrganicItem[] | null }>("serp/google/organic/live/regular", payload, EST.serpPage);
    google = organicResults(await resolvedItems(result?.items, deps.redirectFetch));
    results = google;
    // An official site needs a second opinion (Google's order was unreliable in 2026-12); a thin search, more results.
    if (kind === "official" || google.length < MIN_RESULTS) {
      bing = organicResults((await c.post<{ items?: OrganicItem[] | null }>("serp/bing/organic/live/regular", payload, EST.serpPage))?.items);
      const seen = new Set(google.map((r) => r.url));
      results = [...google, ...bing.filter((r) => !seen.has(r.url))].slice(0, DEPTH);
      engine = "google+bing";
    }
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    await write(e instanceof DataForSeoError && e.code === "budget" ? "skipped" : "failed", msg, {});
    if (e instanceof DataForSeoError) throw new CallbackError(msg, e.code === "budget" ? 429 : 502, e.code);
    throw e;
  }
  return { results, google, bing, costUsd: c.spent, db, record: (extra) => write("succeeded", null, { engine, ...extra }) };
}

/** POST /editorial/research/web-search — the researcher's web_search tool. */
export async function webSearchCallback(body: unknown, deps: WebResearchDeps = {}) {
  const b = parse(searchBody, body);
  const r = await search(b.runId, b.query, "search", deps);
  await r.record({});
  log.info("research web search", { operation: RESEARCH_JOB_TYPE, outcome: "succeeded" });
  return { query: b.query, results: r.results };
}

/** POST /editorial/research/official-site — the researcher's official_site tool: a vendor's site, confirmed by Google and Bing. */
export async function officialSiteCallback(body: unknown, deps: WebResearchDeps = {}) {
  const b = parse(officialBody, body);
  const r = await search(b.runId, b.name, "official", deps);
  const top = officialFromBoth(r.google, r.bing, b.name);
  const site = top ? siteOf(top.domain) : null;
  await r.record({ officialSite: site, name: b.name });
  return site
    ? { name: b.name, site, url: top!.url, title: top!.title, note: `Pages on ${site} and its subdomains count as official sources for ${b.name}.` }
    : { name: b.name, site: null, note: `Google and Bing agreed on no official site for “${b.name}”; try the vendor's own name.` };
}

/**
 * Which external sources of a brief count towards the minimum when the run searched the web: a page the researcher
 * found through web search counts only when it is official (a documentation site the crews may always read, or a
 * vendor site confirmed with official_site). Sources the workflow gave it (the topic's own, stored data) count as before.
 */
export function countsAsIndependent(url: string, web: { hosts: string[]; officialSites: string[] }, docs: string[], given: string[]): boolean {
  const h = hostOf(url);
  if (!h) return false;
  if (!web.hosts.some((x) => onSite(h, x))) return true; // not from web search: as before
  if (given.some((g) => onSite(h, g))) return true;
  if (docs.some((d) => onSite(h, d))) return true;
  return web.officialSites.some((s) => onSite(h, s));
}
