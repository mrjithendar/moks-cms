import { sql } from "drizzle-orm";
import { inMarketSql } from "../keyword-metrics-sql";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { dfsCredentials } from "../dataforseo";
import type { SeoSettings } from "../settings";
import { addDays, daysBetween } from "../sqlutil";

/**
 * How fresh each data source behind the SEO strategy and content performance flows is (D-182). Facts only: the latest
 * day (or check) the source has data for, its age, how many days of the analysed window it covers, and how its last
 * sync ended. No "stale after N days" threshold is applied: the reports show the age and the flows' agents are told it.
 *
 * `state` is the first of these that applies:
 *   not_configured    the integration is not set up (Search Console / GA4 never connected; DataForSEO without credentials
 *                     or switched off) and there is no data either
 *   no_data           nothing synced, ever
 *   last_sync_failed  the most recent sync failed, so the data stops at `latestDate`
 *   no_rows           the most recent sync succeeded but wrote nothing (GA4 receiving no hits looks like this)
 *   ok                otherwise; `ageDays` and `coverage` still say how current and complete it is
 */
export type SourceKey = "gsc" | "ga4" | "dataforseo_keywords" | "serp_ranks" | "cms";
export type FreshnessState = "ok" | "no_rows" | "last_sync_failed" | "no_data" | "not_configured";
export type Freshness = {
  source: SourceKey;
  label: string;
  configured: boolean | null;
  latestDate: string | null;
  ageDays: number | null;
  /** Days of the analysed window with data (date-based sources only). */
  coverage: { from: string; to: string; days: number; covered: number } | null;
  lastSync: { at: string | null; status: string; rows: number; error: string | null } | null;
  state: FreshnessState;
  note: string;
};

const LABELS: Record<SourceKey, string> = {
  gsc: "Google Search Console",
  ga4: "Google Analytics 4",
  dataforseo_keywords: "DataForSEO keyword data (estimates)",
  serp_ranks: "DataForSEO live Google ranks",
  cms: "Published CMS content",
};
const SYNC_JOB: Partial<Record<SourceKey, string>> = { gsc: "gsc_sync", ga4: "ga4_sync", dataforseo_keywords: "dataforseo_keywords", serp_ranks: "serp_ranks" };

const day = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).slice(0, 10));

export async function dataFreshness(db: Db, s: SeoSettings, opts: { now?: Date; window?: [string, string] | null; env?: Record<string, string | undefined> } = {}): Promise<Freshness[]> {
  const market = { locationCode: s.dataforseo.locationCode, languageCode: s.dataforseo.languageCode }; // D-364: the configured market's freshness
  const now = opts.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const window = opts.window ?? null;
  const integrations = new Map(rowsOf<{ provider: string; status: string }>(await db.execute(sql`select provider, status from seo_integrations`)).map((r) => [r.provider, r.status]));
  const jobs = new Map(
    rowsOf<{ job_type: string; status: string; finished_at: string | null; started_at: string; rows_written: number; error: string | null }>(
      await db.execute(sql`
        select distinct on (job_type) job_type, status, finished_at::text, started_at::text, rows_written, error from seo_sync_jobs
        where job_type in ('gsc_sync', 'ga4_sync', 'dataforseo_keywords', 'serp_ranks') and status <> 'running'
        order by job_type, started_at desc`),
    ).map((r) => [r.job_type, r]),
  );
  const [latest] = rowsOf<{ gsc: string | null; ga4: string | null; kw: string | null; serp: string | null; posts: number }>(
    await db.execute(sql`
      select (select max(date)::text from seo_gsc_daily_totals where search_type = 'web') as gsc,
        (select max(date)::text from seo_ga4_page_daily) as ga4,
        (select max(fetched_at)::text from seo_keyword_metrics m where ${inMarketSql("m", market)}) as kw,
        (select max(checked_on)::text from seo_serp_ranks r where ${inMarketSql("r", market)}) as serp,
        (select count(*)::int from post where status = 'published' and deleted_at is null) as posts`),
  );
  const covered = async (source: "gsc" | "ga4"): Promise<number> => {
    if (!window) return 0;
    const q =
      source === "gsc"
        ? sql`select count(distinct date)::int as n from seo_gsc_daily_totals where search_type = 'web' and date between ${window[0]} and ${window[1]}`
        : sql`select count(distinct date)::int as n from seo_ga4_page_daily where date between ${window[0]} and ${window[1]}`;
    return Number(rowsOf<{ n: number }>(await db.execute(q))[0]?.n ?? 0);
  };
  const dfsOn = s.dataforseo.enabled && Boolean(dfsCredentials(opts.env ?? process.env));

  const out: Freshness[] = [];
  const make = async (source: SourceKey, latestDate: string | null, configured: boolean | null, dated: boolean): Promise<Freshness> => {
    const job = SYNC_JOB[source] ? jobs.get(SYNC_JOB[source]!) : undefined;
    const lastSync = job ? { at: job.finished_at ?? job.started_at, status: job.status, rows: Number(job.rows_written ?? 0), error: job.error ? job.error.slice(0, 300) : null } : null;
    const coverage = dated && window ? { from: window[0], to: window[1], days: daysBetween(window[0], window[1]) + 1, covered: await covered(source as "gsc" | "ga4") } : null;
    const ageDays = latestDate ? Math.max(0, daysBetween(latestDate, today)) : null;
    let state: FreshnessState = "ok";
    if (!latestDate && configured === false) state = "not_configured";
    else if (!latestDate) state = "no_data";
    else if (lastSync?.status === "failed") state = "last_sync_failed";
    else if (lastSync && lastSync.status !== "failed" && lastSync.rows === 0 && source !== "serp_ranks") state = "no_rows";
    const parts: string[] = [];
    if (state === "not_configured") parts.push("not set up");
    else if (!latestDate) parts.push("no data synced yet");
    else parts.push(`data through ${latestDate} (${ageDays} day${ageDays === 1 ? "" : "s"} old)`);
    if (coverage) parts.push(`covers ${coverage.covered} of ${coverage.days} days of ${coverage.from}..${coverage.to}`);
    if (lastSync) parts.push(`last sync ${lastSync.status}${lastSync.status === "failed" && lastSync.error ? ` (${lastSync.error.slice(0, 120)})` : ""}, ${lastSync.rows} row${lastSync.rows === 1 ? "" : "s"}`);
    return { source, label: LABELS[source], configured, latestDate, ageDays, coverage, lastSync, state, note: parts.join("; ") };
  };
  const configured = (p: string): boolean | null => (integrations.has(p) ? integrations.get(p) !== "not_configured" : null);
  out.push(await make("gsc", day(latest?.gsc), configured("gsc"), true));
  out.push(await make("ga4", day(latest?.ga4), configured("ga4"), true));
  out.push(await make("dataforseo_keywords", day(latest?.kw), dfsOn, false));
  out.push(await make("serp_ranks", day(latest?.serp), dfsOn, false));
  const posts = Number(latest?.posts ?? 0);
  out.push({ source: "cms", label: LABELS.cms, configured: true, latestDate: today, ageDays: 0, coverage: null, lastSync: null, state: posts ? "ok" : "no_data", note: `${posts} published article${posts === 1 ? "" : "s"}, read live` });
  return out;
}

/** The analysed window and the one before it, both `days` long, ending on `asOf`. */
export function periodsFor(asOf: string, days: number): { current: [string, string]; previous: [string, string] } {
  return { current: [addDays(asOf, -(days - 1)), asOf], previous: [addDays(asOf, -(2 * days - 1)), addDays(asOf, -days)] };
}
