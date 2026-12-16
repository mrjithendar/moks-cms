import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { SkipRun, type RunContext, type RunOutcome } from "./jobs";
import type { SeoSettings } from "./settings";
import { addDays } from "./sqlutil";
import type { Market } from "./keyword-metrics-sql";
import { siteOrigin } from "./urls";
import { ownedFeatures, serpFeatures } from "./serp-features";

/**
 * DataForSEO (pay as you go; https://dataforseo.com): the licensed third-party source the keyword pages lacked.
 *
 * - `dataforseo_keywords`: search volume, keyword difficulty, CPC and intent for the top Search Console queries and every
 *   tracked keyword (DataForSEO Labs keyword_overview, ≤ 700 keywords per request). Only rows older than `refreshDays`
 *   are fetched again, so the daily run is usually free.
 * - `serp_ranks`: the live Google position of every tracked keyword (SERP API, organic, `depth` results), with the
 *   top results (competitors) and whether the page shows an AI Overview. Works for keywords the site does not rank for
 *   yet, which Search Console cannot show.
 * - `backlinks`: referring-domain snapshot of this site (Backlinks API; DataForSEO bills that API with its own monthly
 *   minimum, so it is off by default). New and lost referring domains are the diff with the previous snapshot.
 *
 * Markets (D-351): keyword metrics are keyed by (query, location, language), so a keyword keeps separate numbers for every
 * market it was bought for; changing the market in settings buys the new market's numbers and keeps the old ones.
 * Readers take one row per query with `keywordMetricsSql`, the configured market's first. Rank rows also carry the
 * device (desktop, and mobile when `rankTracking.mobile` is on); readers default to desktop.
 *
 * Credentials come only from the environment (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD; the Kubernetes Secret), never the
 * database. Spend is the `cost` DataForSEO returns, stored on each job row (detail.costUsd) and capped by
 * `dataforseo.monthlyBudgetUsd`: a run stops before a request that would cross the cap.
 */
export const DFS_JOB_TYPES = ["dataforseo_keywords", "serp_ranks", "backlinks"] as const;
/** Every job row whose detail.costUsd counts towards the monthly budget: the jobs above, topic discovery's keyword ideas (D-178) and the researcher's web searches (D-191). */
export const DFS_SPEND_JOB_TYPES = [...DFS_JOB_TYPES, "dataforseo_discovery", "dataforseo_research"] as const;
const BASE = "https://api.dataforseo.com/v3";
const KEYWORDS_PER_REQUEST = 700;
/** Upper bounds used to refuse a request before it is sent (the real cost comes back in the response). */
export const EST = { keywordTask: 0.0101, perKeyword: 0.0001, serpPage: 0.002, backlinksSummary: 0.02, referringDomains: 0.05 };

export type DfsDeps = { fetchImpl?: typeof fetch; env?: Record<string, string | undefined> };

export class DataForSeoError extends Error {
  constructor(
    message: string,
    readonly code: "auth" | "quota" | "budget" | "api" | "network",
  ) {
    super(message);
  }
}

export function dfsCredentials(env: Record<string, string | undefined> = process.env): { login: string; password: string } | null {
  const login = env.DATAFORSEO_LOGIN?.trim();
  const password = env.DATAFORSEO_PASSWORD?.trim();
  return login && password ? { login, password } : null;
}

type DfsTask<T> = { status_code: number; status_message: string; cost?: number; result: T[] | null };
type DfsResponse<T> = { status_code: number; status_message: string; cost?: number; tasks?: DfsTask<T>[] };

/** Advisory lock: one DataForSEO budget reservation at a time, whichever process spends (D-340). */
const DFS_BUDGET_LOCK = 7_250_336;
/** A hold not settled within this time (its process died mid-request) stops counting. */
const HOLD_TTL_MINUTES = 30;
/** After settling, the hold keeps counting until the run's job row (which monthSpend reads) has surely been written. */
const SETTLED_GRACE_MINUTES = 5;

/**
 * Concurrent runs share one monthly budget (D-340). Each metered client keeps one row in dataforseo_budget_holds: before
 * a request it reserves `spent + estimate` under an advisory lock, after the request the row holds what was really
 * spent. The budget left is the monthly cap minus the job rows' recorded spend minus every other live hold, so two runs
 * can no longer both spend the same remaining dollars.
 */
export class DfsBudgetLedger {
  readonly id = crypto.randomUUID();
  constructor(
    private readonly db: Db,
    private readonly budgetUsd: number,
    private readonly holder: string,
    private readonly now: Date = new Date(),
  ) {}

  /** What this client may still spend, counting every other run's hold; reserves `spent + estimate` when it fits. */
  async reserve(spent: number, estimate: number): Promise<number> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${DFS_BUDGET_LOCK})`);
      const used = await monthSpend(tx as unknown as Db, this.now);
      const [h] = rowsOf<{ held: number | null }>(await tx.execute(sql`select sum(amount_usd) as held from dataforseo_budget_holds where expires_at > now() and id <> ${this.id}`));
      const left = this.budgetUsd - used - Number(h?.held ?? 0) - spent;
      if (estimate <= left) {
        await tx.execute(sql`
          insert into dataforseo_budget_holds (id, holder, amount_usd, expires_at) values (${this.id}, ${this.holder}, ${spent + estimate}, now() + make_interval(mins => ${HOLD_TTL_MINUTES}))
          on conflict (id) do update set amount_usd = excluded.amount_usd, expires_at = excluded.expires_at`);
      }
      return left;
    });
  }

  /** The hold now covers only what was really spent. */
  async settle(spent: number): Promise<void> {
    await this.db.execute(sql`update dataforseo_budget_holds set amount_usd = ${spent} where id = ${this.id}`);
  }

  /** Drop the hold once the spend is on a job row; `graceMinutes` keeps it counting until a row written later exists. */
  async release(spent: number, graceMinutes = 0): Promise<void> {
    await (graceMinutes > 0
      ? this.db.execute(sql`update dataforseo_budget_holds set amount_usd = ${spent}, expires_at = now() + make_interval(mins => ${graceMinutes}) where id = ${this.id}`)
      : this.db.execute(sql`delete from dataforseo_budget_holds where id = ${this.id}`)
    ).catch((err) => log.warn("dataforseo budget hold not released", { operation: "dataforseo_budget", holder: this.holder, err }));
  }

  /** Budget left before any request, counting other runs' holds (no reservation). */
  async left(): Promise<number> {
    const used = await monthSpend(this.db, this.now);
    const [h] = rowsOf<{ held: number | null }>(await this.db.execute(sql`select sum(amount_usd) as held from dataforseo_budget_holds where expires_at > now() and id <> ${this.id}`));
    return this.budgetUsd - used - Number(h?.held ?? 0);
  }
}

/** One metered client per run: every request checks the remaining budget first and adds the returned cost. */
export class DfsClient {
  spent = 0;
  requests = 0;
  constructor(
    private readonly creds: { login: string; password: string },
    private readonly budgetLeft: number,
    private readonly fetchImpl: typeof fetch = fetch,
    /** Shared with other runs (D-340); without it only this client's own spend is counted. */
    readonly ledger: DfsBudgetLedger | null = null,
  ) {}

  get remaining() {
    return this.budgetLeft - this.spent;
  }

  async post<T>(path: string, payload: Record<string, unknown>, estimate: number): Promise<T> {
    const refuse = (left: number) => new DataForSeoError(`Monthly DataForSEO budget reached (about $${Math.max(0, left).toFixed(2)} left, next request up to $${estimate.toFixed(3)}).`, "budget");
    if (estimate > this.remaining) throw refuse(this.remaining);
    if (this.ledger) {
      const left = await this.ledger.reserve(this.spent, estimate);
      if (estimate > left) throw refuse(left);
    }
    try {
      return await this.send<T>(path, payload);
    } finally {
      if (this.ledger) await this.ledger.settle(this.spent).catch((err) => log.warn("dataforseo budget hold not settled", { operation: "dataforseo_budget", err }));
    }
  }

  private async send<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${BASE}/${path}`, {
        method: "POST",
        headers: { Authorization: `Basic ${Buffer.from(`${this.creds.login}:${this.creds.password}`).toString("base64")}`, "Content-Type": "application/json" },
        body: JSON.stringify([payload]),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new DataForSeoError(`DataForSEO request failed: ${(e as Error).message}`.slice(0, 300), "network");
    }
    this.requests++;
    if (!res.ok) throw dfsRefusal(res.status, await res.json().catch(() => null));
    const body = (await res.json()) as DfsResponse<T>;
    this.spent += Number(body.cost ?? 0);
    const task = body.tasks?.[0];
    const code = task?.status_code ?? body.status_code;
    if (code !== 20000) {
      const msg = `DataForSEO ${code}: ${task?.status_message ?? body.status_message}`.slice(0, 300);
      throw new DataForSeoError(msg, dfsErrorKind(200, code));
    }
    return (task?.result?.[0] ?? null) as T;
  }
}

function dfsErrorKind(httpStatus: number, code: number | null): DataForSeoError["code"] {
  if (httpStatus === 402 || (code !== null && code >= 40200 && code < 40300)) return "quota";
  if (httpStatus === 401 || httpStatus === 403 || (code !== null && code >= 40100 && code < 40200)) return "auth";
  return "api";
}

/**
 * The error for a request DataForSEO turned down with an HTTP error. Its body still carries DataForSEO's own
 * status_code and status_message, and that reason is what a person needs: an account that is not verified yet answers
 * HTTP 403 with 40104 "Please verify your account before using the API" on every data API, while the login itself
 * works (the free account endpoint answers). Only without such a body is the reason guessed from the HTTP status.
 */
export function dfsRefusal(httpStatus: number, body: unknown): DataForSeoError {
  const b = (body && typeof body === "object" ? body : {}) as { status_code?: unknown; status_message?: unknown };
  const code = typeof b.status_code === "number" ? b.status_code : null;
  const kind = dfsErrorKind(httpStatus, code);
  if (code !== null && typeof b.status_message === "string" && b.status_message.trim()) {
    return new DataForSeoError(`DataForSEO ${code}: ${b.status_message.trim()}`.slice(0, 300), kind);
  }
  const guess =
    httpStatus === 401 ? "DataForSEO refused the credentials (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD)."
    : httpStatus === 402 ? "DataForSEO account has no funds left."
    : httpStatus === 403 ? "DataForSEO refused the request (HTTP 403) without a reason."
    : `DataForSEO HTTP ${httpStatus}.`;
  return new DataForSeoError(guess, kind);
}

/** USD spent on DataForSEO this calendar month (UTC), from the job rows. */
export async function monthSpend(db: Db, now = new Date()): Promise<number> {
  const month = `${now.toISOString().slice(0, 7)}-01`;
  const [r] = rowsOf<{ usd: number | null }>(
    await db.execute(sql`select sum((detail->>'costUsd')::float8) as usd from seo_sync_jobs where job_type = any(${`{${DFS_SPEND_JOB_TYPES.join(",")}}`}::text[]) and started_at >= ${month}::date`),
  );
  return Number(r?.usd ?? 0);
}

async function client(ctx: RunContext, deps: DfsDeps): Promise<DfsClient> {
  const d = ctx.settings.dataforseo;
  if (!d.enabled) throw new SkipRun("DataForSEO is switched off (Settings → Integrations → DataForSEO).", "disabled");
  const creds = dfsCredentials(deps.env ?? ctx.deps.env);
  if (!creds) throw new SkipRun("DataForSEO credentials are not configured (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD).", "not_configured");
  const ledger = new DfsBudgetLedger(ctx.db, d.monthlyBudgetUsd, "metered_job", ctx.now);
  const left = await ledger.left();
  if (left <= 0) throw new SkipRun(`Monthly DataForSEO budget of $${d.monthlyBudgetUsd} reached.`, "budget");
  return new DfsClient(creds, left, deps.fetchImpl ?? ctx.deps.fetchImpl, ledger);
}

/** Wraps a run: records spend on the job row, maps API errors to the job outcome, keeps partial work. */
async function metered(ctx: RunContext, deps: DfsDeps, body: (c: DfsClient) => Promise<{ rows: number; detail?: Record<string, unknown> }>): Promise<RunOutcome> {
  const c = await client(ctx, deps);
  try {
    const r = await body(c);
    ctx.stats.apiRequests += c.requests;
    return { status: "succeeded", rows: r.rows, detail: { ...r.detail, costUsd: round(c.spent), requests: c.requests } };
  } catch (e) {
    ctx.stats.apiRequests += c.requests;
    if (!(e instanceof DataForSeoError)) throw e;
    const partial = e.code === "budget" && c.requests > 0;
    return { status: partial ? "partial" : e.code === "budget" ? "skipped" : "failed", rows: 0, error: e.message, errorCode: e.code, detail: { costUsd: round(c.spent), requests: c.requests } };
  } finally {
    // The runner writes the job row (detail.costUsd) right after this returns; until then the hold keeps the spend counted.
    await c.ledger?.release(c.spent, SETTLED_GRACE_MINUTES);
  }
}

/** A Postgres text[] literal (the pattern keywords.ts uses for `any(...)`). */
const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
const round = (n: number) => Math.round(n * 1e5) / 1e5;

export { keywordMetricsSql, type Market } from "./keyword-metrics-sql";
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
const float = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

// --- Keyword metrics ---------------------------------------------------------------------------------------------

type KeywordOverviewItem = {
  keyword: string;
  keyword_info?: { search_volume?: number | null; cpc?: number | null; competition?: number | null; monthly_searches?: { year: number; month: number; search_volume: number | null }[] | null } | null;
  keyword_properties?: { keyword_difficulty?: number | null } | null;
  search_intent_info?: { main_intent?: string | null } | null;
};

/** Queries whose metrics are missing or older than `refreshDays`: tracked keywords first, then by impressions. */
export async function staleKeywords(db: Db, s: SeoSettings["dataforseo"], now: Date, opts: { topics?: boolean } = {}): Promise<string[]> {
  const since = addDays(now.toISOString().slice(0, 10), -90);
  const cutoff = new Date(now.getTime() - s.keywordMetrics.refreshDays * 86_400_000).toISOString();
  // Topic ranking's "look up keywords" (D-151): open topics' titles and keywords come right after tracked keywords.
  const topics = opts.topics
    ? sql`union all select lower(q), 1e11::float8 from seo_topic_candidates c, unnest(array[regexp_replace(c.title, '#', '', 'g')] || c.keywords) q where c.status = 'new' and c.validation_status in ('new', 'valid', 'held')`
    : sql``;
  const rows = rowsOf<{ query: string }>(
    await db.execute(sql`
      with candidates as (
        select query, 1e12::float8 as weight from seo_tracked_keywords
        ${topics}
        union all
        select query, sum(impressions)::float8 from seo_gsc_query_daily where search_type = 'web' and date > ${since} group by query),
      ranked as (select query, max(weight) as weight from candidates group by query order by 2 desc limit ${s.keywordMetrics.maxKeywords})
      select r.query from ranked r left join seo_keyword_metrics m on m.query = r.query and m.location_code = ${s.locationCode} and m.language_code = ${s.languageCode}
      where (m.query is null or m.fetched_at < ${cutoff})
        and not exists (select 1 from seo_keyword_ignores i where i.query = r.query)
        and length(r.query) <= 80 and array_length(regexp_split_to_array(trim(r.query), '\\s+'), 1) <= 10
      order by r.weight desc`),
  );
  return rows.map((r) => r.query);
}

/**
 * Why a keyword-metrics run bought nothing, in words for Data sync and the flow's run log: how many queries have
 * metrics for this location and language, and the day the oldest of them is due again (`refreshDays` after it was
 * fetched).
 */
export async function upToDateNote(db: Db, s: SeoSettings["dataforseo"]): Promise<string> {
  const [r] = rowsOf<{ n: number; oldest: string | null }>(
    await db.execute(sql`select count(*)::int as n, min(fetched_at)::text as oldest from seo_keyword_metrics where location_code = ${s.locationCode} and language_code = ${s.languageCode}`),
  );
  const n = Number(r?.n ?? 0);
  const days = s.keywordMetrics.refreshDays;
  if (!n) return "Nothing to buy: no Search Console query or tracked keyword needs metrics yet.";
  const due = r?.oldest ? new Date(new Date(r.oldest).getTime() + days * 86_400_000).toISOString().slice(0, 10) : null;
  return `Nothing to buy: all ${n.toLocaleString("en")} stored keyword metrics are less than ${days} day${days === 1 ? "" : "s"} old${due ? `; the oldest are due again on ${due}` : ""}. New queries are bought on the day they appear.`;
}

export async function runKeywordMetrics(ctx: RunContext, deps: DfsDeps = {}): Promise<RunOutcome> {
  const s = ctx.settings.dataforseo;
  if (!s.keywordMetrics.enabled) throw new SkipRun("Keyword metrics are switched off.", "disabled");
  const lookupTopics = await import("../editorial/ranking").then((m) => m.getRankingSettings()).then((r) => r.lookupKeywords).catch(() => false);
  const queries = await staleKeywords(ctx.db, s, ctx.now, { topics: lookupTopics });
  // Nothing stale: still a success, but it says why no row was written (the GA4 no_data pattern, D-172).
  if (!queries.length) return { status: "succeeded", rows: 0, error: await upToDateNote(ctx.db, s), errorCode: "up_to_date", detail: { costUsd: 0, upToDate: true } };
  return metered(ctx, deps, async (c) => {
    let rows = 0;
    for (let i = 0; i < queries.length; i += KEYWORDS_PER_REQUEST) {
      const batch = queries.slice(i, i + KEYWORDS_PER_REQUEST);
      const result = await c.post<{ items?: KeywordOverviewItem[] | null }>("dataforseo_labs/google/keyword_overview/live", { keywords: batch, location_code: s.locationCode, language_code: s.languageCode, include_serp_info: false }, EST.keywordTask + EST.perKeyword * batch.length);
      const byKeyword = new Map((result?.items ?? []).map((it) => [it.keyword.toLowerCase(), it]));
      // Every requested keyword gets a row, also those DataForSEO has no data for (volume null), so they are not re-bought daily.
      const values = batch.map((q) => {
        const it = byKeyword.get(q.toLowerCase());
        const ki = it?.keyword_info ?? {};
        const monthly = (ki.monthly_searches ?? []).slice(0, 12).map((m) => ({ month: `${m.year}-${String(m.month).padStart(2, "0")}`, volume: m.search_volume }));
        return sql`(${q}, ${s.locationCode}, ${s.languageCode}, ${int(ki.search_volume)}, ${int(it?.keyword_properties?.keyword_difficulty)}, ${float(ki.cpc)}, ${float(ki.competition)}, ${it?.search_intent_info?.main_intent ?? null}, ${JSON.stringify(monthly)}::jsonb, ${ctx.now.toISOString()})`;
      });
      await ctx.db.execute(sql`
        insert into seo_keyword_metrics (query, location_code, language_code, search_volume, keyword_difficulty, cpc, competition, main_intent, monthly_searches, fetched_at)
        values ${sql.join(values, sql`, `)}
        on conflict (query, location_code, language_code) do update set search_volume = excluded.search_volume,
          keyword_difficulty = excluded.keyword_difficulty, cpc = excluded.cpc, competition = excluded.competition, main_intent = excluded.main_intent,
          monthly_searches = excluded.monthly_searches, fetched_at = excluded.fetched_at`);
      rows += batch.length;
      await ctx.heartbeat();
    }
    return { rows, detail: { keywords: rows } };
  });
}

// --- Topic discovery: keyword ideas (D-178) ------------------------------------------------------------------------

export type KeywordIdea = { keyword: string; searchVolume: number | null; keywordDifficulty: number | null; cpc: number | null; competition: number | null; mainIntent: string | null; monthly: { month: string; volume: number | null }[] };

/** One keyword idea from a Labs item (pure). */
export function ideaOf(it: KeywordOverviewItem): KeywordIdea {
  const ki = it.keyword_info ?? {};
  return {
    keyword: it.keyword.toLowerCase(),
    searchVolume: int(ki.search_volume),
    keywordDifficulty: int(it.keyword_properties?.keyword_difficulty),
    cpc: float(ki.cpc),
    competition: float(ki.competition),
    mainIntent: it.search_intent_info?.main_intent ?? null,
    monthly: (ki.monthly_searches ?? []).slice(0, 12).map((m) => ({ month: `${m.year}-${String(m.month).padStart(2, "0")}`, volume: m.search_volume })),
  };
}

/**
 * Labs keyword ideas (Live) for topic discovery's seed keywords, within the monthly budget. The ideas' metrics are
 * stored in seo_keyword_metrics (they were paid for; ranking reads them), and one seo_sync_jobs row
 * (`dataforseo_discovery`, detail.costUsd) records the request, so monthSpend counts it. Throws DataForSeoError.
 */
export async function discoveryKeywordIdeas(
  db: Db,
  s: SeoSettings["dataforseo"],
  seeds: string[],
  opts: { maxIdeas: number | null; runId: string; creds: { login: string; password: string }; now?: Date; fetchImpl?: typeof fetch },
): Promise<{ ideas: KeywordIdea[]; costUsd: number }> {
  const now = opts.now ?? new Date();
  const ledger = new DfsBudgetLedger(db, s.monthlyBudgetUsd, `dataforseo_discovery:${opts.runId}`, now);
  const c = new DfsClient(opts.creds, await ledger.left(), opts.fetchImpl, ledger);
  const limit = opts.maxIdeas;
  let status: "succeeded" | "failed" | "skipped" = "succeeded";
  let error: string | null = null;
  let ideas: KeywordIdea[] = [];
  try {
    const result = await c.post<{ items?: KeywordOverviewItem[] | null }>(
      "dataforseo_labs/google/keyword_ideas/live",
      { keywords: seeds.slice(0, 200), location_code: s.locationCode, language_code: s.languageCode, include_serp_info: false, order_by: ["keyword_info.search_volume,desc"], ...(limit !== null ? { limit } : {}) },
      EST.keywordTask + EST.perKeyword * (limit ?? 1000),
    );
    ideas = (result?.items ?? []).filter((it) => it?.keyword).map(ideaOf);
    if (ideas.length) {
      const values = ideas.map((i) => sql`(${i.keyword}, ${s.locationCode}, ${s.languageCode}, ${i.searchVolume}, ${i.keywordDifficulty}, ${i.cpc}, ${i.competition}, ${i.mainIntent}, ${JSON.stringify(i.monthly)}::jsonb, now())`);
      await db.execute(sql`
        insert into seo_keyword_metrics (query, location_code, language_code, search_volume, keyword_difficulty, cpc, competition, main_intent, monthly_searches, fetched_at)
        values ${sql.join(values, sql`, `)}
        on conflict (query, location_code, language_code) do update set search_volume = excluded.search_volume,
          keyword_difficulty = excluded.keyword_difficulty, cpc = excluded.cpc, competition = excluded.competition, main_intent = excluded.main_intent,
          monthly_searches = excluded.monthly_searches, fetched_at = excluded.fetched_at`);
    }
    return { ideas, costUsd: round(c.spent) };
  } catch (e) {
    status = e instanceof DataForSeoError && e.code === "budget" ? "skipped" : "failed";
    error = (e as Error).message.slice(0, 300);
    throw e;
  } finally {
    await db
      .execute(
        sql`insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, api_requests, error, correlation_id, actor, detail)
          values ('dataforseo_discovery', 'schedule', ${status}, ${now.toISOString()}::timestamptz, now(), ${ideas.length}, ${c.requests}, ${error}, ${opts.runId}, 'find_content_topics_flow',
            ${JSON.stringify({ via: "find_content_topics_flow", seeds: seeds.length, ideas: ideas.length, costUsd: round(c.spent), requests: c.requests })}::jsonb)`,
      )
      .catch((err) => log.warn("dataforseo discovery job row not written", { operation: "dataforseo_discovery", err }));
    await ledger.release(c.spent);
  }
}

// --- SERP rank tracking ------------------------------------------------------------------------------------------

type SerpItem = { type: string; rank_group?: number; rank_absolute?: number; domain?: string; url?: string; title?: string; items?: unknown };
type SerpResult = { item_types?: string[] | null; items?: SerpItem[] | null; se_results_count?: number | null };

const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");

/** Our organic position (rank_group) and the top organic results, from one SERP. */
export function readSerp(result: SerpResult | null, host: string): { position: number | null; url: string | null; aiOverview: boolean; itemTypes: string[]; ownedFeatures: string[]; top: { position: number; domain: string; url: string; title: string }[] } {
  const organic = (result?.items ?? []).filter((i) => i.type === "organic" && i.domain && i.url);
  const own = organic.find((i) => bare(i.domain!) === bare(host) || bare(i.domain!).endsWith(`.${bare(host)}`));
  const itemTypes = [...new Set(result?.item_types ?? [])];
  return {
    position: own?.rank_group ?? null,
    url: own?.url ?? null,
    aiOverview: itemTypes.includes("ai_overview"),
    itemTypes,
    // D-358: which SERP features link to the site (featured snippet, people also ask, videos, ...).
    ownedFeatures: ownedFeatures(result?.items, host),
    top: organic.slice(0, 10).map((i) => ({ position: i.rank_group ?? 0, domain: bare(i.domain!), url: i.url!, title: (i.title ?? "").slice(0, 200) })),
  };
}

/** The devices a rank run checks: always desktop, and mobile when switched on (each doubles the requests). */
export function rankDevices(r: { mobile?: boolean }): ("desktop" | "mobile")[] {
  return r.mobile ? ["desktop", "mobile"] : ["desktop"];
}

export async function runSerpRanks(ctx: RunContext, deps: DfsDeps = {}): Promise<RunOutcome> {
  const s = ctx.settings.dataforseo;
  if (!s.rankTracking.enabled) throw new SkipRun("Rank tracking is switched off.", "disabled");
  const tracked = rowsOf<{ query: string }>(await ctx.db.execute(sql`select query from seo_tracked_keywords order by added_at`)).map((r) => r.query);
  // Like AI visibility without prompts: nothing to check is a skipped run that says what to do, not a silent success.
  if (!tracked.length) return { status: "skipped", rows: 0, error: "No tracked keywords yet: add some on Keywords → Tracked keywords, or use “Track” on a row of Keyword opportunities.", errorCode: "no_tracked_keywords", detail: { costUsd: 0, tracked: 0 } };
  const host = siteOrigin(ctx.deps.env ?? process.env).hostname;
  const day = ctx.now.toISOString().slice(0, 10);
  const pages = Math.ceil(s.rankTracking.depth / 10);
  const devices = rankDevices(s.rankTracking);
  return metered(ctx, deps, async (c) => {
    let rows = 0;
    for (const query of tracked) {
      // Desktop first: when the budget runs out mid-run, every keyword checked so far has its desktop rank.
      for (const device of devices) {
        const result = await c.post<SerpResult>("serp/google/organic/live/regular", { keyword: query, location_code: s.locationCode, language_code: s.languageCode, depth: s.rankTracking.depth, device }, EST.serpPage * pages);
        const r = readSerp(result, host);
        await ctx.db.execute(sql`
          insert into seo_serp_ranks (query, checked_on, location_code, language_code, device, position, url, ai_overview, item_types, owned_features, top_results, checked_at)
          values (${query}, ${day}, ${s.locationCode}, ${s.languageCode}, ${device}, ${r.position}, ${r.url}, ${r.aiOverview}, ${JSON.stringify(r.itemTypes)}::jsonb, ${JSON.stringify(r.ownedFeatures)}::jsonb, ${JSON.stringify(r.top)}::jsonb, ${ctx.now.toISOString()})
          on conflict (query, checked_on, location_code, language_code, device) do update set position = excluded.position, url = excluded.url, ai_overview = excluded.ai_overview,
            item_types = excluded.item_types, owned_features = excluded.owned_features, top_results = excluded.top_results, checked_at = excluded.checked_at`);
        rows++;
        await ctx.heartbeat();
      }
    }
    return { rows, detail: { tracked: tracked.length, devices } };
  });
}

// --- Backlinks ---------------------------------------------------------------------------------------------------

type BacklinksSummary = Record<string, unknown> & { backlinks?: number; referring_domains?: number; rank?: number; broken_backlinks?: number; referring_domains_nofollow?: number; backlinks_spam_score?: number };
type ReferringDomain = { domain: string; rank?: number | null; backlinks?: number | null; first_seen?: string | null; backlinks_spam_score?: number | null };

export async function runBacklinks(ctx: RunContext, deps: DfsDeps = {}): Promise<RunOutcome> {
  if (!ctx.settings.dataforseo.backlinks.enabled) throw new SkipRun("Backlinks are switched off (the Backlinks API needs its own DataForSEO subscription).", "disabled");
  const target = bare(siteOrigin(ctx.deps.env ?? process.env).hostname);
  return metered(ctx, deps, async (c) => {
    const summary = await c.post<BacklinksSummary>("backlinks/summary/live", { target, include_subdomains: true }, EST.backlinksSummary);
    const domains = await c.post<{ items?: ReferringDomain[] | null }>("backlinks/referring_domains/live", { target, include_subdomains: true, limit: 1000, order_by: ["rank,desc"], exclude_internal_backlinks: true }, EST.referringDomains);
    const keep = ["backlinks", "referring_domains", "referring_main_domains", "referring_domains_nofollow", "rank", "broken_backlinks", "broken_pages", "backlinks_spam_score", "referring_ips"];
    const sum = Object.fromEntries(keep.filter((k) => summary?.[k] !== undefined).map((k) => [k, summary![k]]));
    const [snap] = rowsOf<{ id: string }>(await ctx.db.execute(sql`insert into seo_backlink_snapshots (target, summary, taken_at) values (${target}, ${JSON.stringify(sum)}::jsonb, ${ctx.now.toISOString()}) returning id`));
    const items = (domains?.items ?? []).filter((d) => d.domain);
    for (let i = 0; i < items.length; i += 200) {
      const chunk = items.slice(i, i + 200).map((d) => sql`(${snap!.id}, ${bare(d.domain)}, ${int(d.rank)}, ${int(d.backlinks)}, ${d.first_seen ? new Date(d.first_seen).toISOString() : null}, ${int(d.backlinks_spam_score)})`);
      await ctx.db.execute(sql`insert into seo_referring_domains (snapshot_id, domain, rank, backlinks, first_seen, spam_score) values ${sql.join(chunk, sql`, `)} on conflict do nothing`);
    }
    // One snapshot per UTC day: a second run on the same day (Run now after the schedule, or twice by hand) replaces
    // the earlier one, so "gained" and "lost" keep comparing with the last different day, not with an hour ago.
    const day = ctx.now.toISOString().slice(0, 10);
    const dayEnd = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();
    const replaced = rowsOf<{ id: string }>(
      await ctx.db.execute(sql`delete from seo_backlink_snapshots where target = ${target} and id <> ${snap!.id} and taken_at >= ${`${day}T00:00:00Z`}::timestamptz and taken_at < ${dayEnd}::timestamptz returning id`),
    ).length;
    if (replaced) log.info("replaced the earlier backlink snapshot of the same day", { operation: "seo_backlinks", correlationId: ctx.correlationId, day, replaced });
    // Keep a year of snapshots.
    await ctx.db.execute(sql`delete from seo_backlink_snapshots where taken_at < ${new Date(ctx.now.getTime() - 365 * 86_400_000).toISOString()}`);
    return { rows: items.length, detail: { snapshotId: snap!.id, referringDomains: sum.referring_domains ?? items.length, ...(replaced ? { replaced } : {}) } };
  });
}

// --- Read side (admin pages, reports) ----------------------------------------------------------------------------

export async function dataForSeoStatus(s: SeoSettings, env: Record<string, string | undefined> = process.env) {
  const db = await getDb();
  const jobs = rowsOf<{ job_type: string; status: string; finished_at: string | null; error: string | null }>(
    await db.execute(sql`select distinct on (job_type) job_type, status, finished_at::text, error from seo_sync_jobs where job_type in ('dataforseo_keywords', 'serp_ranks', 'backlinks') order by job_type, started_at desc`),
  );
  return { enabled: s.dataforseo.enabled, credentials: Boolean(dfsCredentials(env)), budgetUsd: s.dataforseo.monthlyBudgetUsd, spentUsd: round(await monthSpend(db)), lastRuns: jobs };
}

/** One stored organic result (readSerp's `top`); rows written before url/title were kept may lack them. */
export type SerpTopResult = { position: number; domain: string; url?: string; title?: string };
type SerpHistory = { latest: { position: number | null; aiOverview: boolean; checkedOn: string; top: SerpTopResult[]; features: string[]; owned: string[] } | null; positions: (number | null)[] };

/**
 * Live Google positions of tracked queries over `days`, oldest first, and the latest check with every stored top
 * result (up to 10, readSerp): with all of them, the domains ranking above the site are complete at positions 6–10 too.
 */
export async function serpHistory(queries: string[], days = 120, opts: { device?: "desktop" | "mobile"; market?: Market | null } = {}) {
  if (!queries.length) return new Map<string, SerpHistory>();
  const db = await getDb();
  const market = opts.market ? sql` and location_code = ${opts.market.locationCode} and language_code = ${opts.market.languageCode}` : sql``;
  const rows = rowsOf<{ query: string; checked_on: string; position: number | null; ai_overview: boolean; top_results: SerpTopResult[] | null; item_types: string[] | null; owned_features: string[] | null }>(
    await db.execute(sql`select query, checked_on::text, position, ai_overview, top_results, item_types, owned_features from seo_serp_ranks where query = any(${textArray(queries)}::text[]) and device = ${opts.device ?? "desktop"}${market} and checked_on > current_date - ${days}::int order by query, checked_on`),
  );
  const out = new Map<string, SerpHistory>();
  for (const r of rows) {
    const e = out.get(r.query) ?? { latest: null, positions: [] };
    e.positions.push(r.position === null ? null : Number(r.position));
    e.latest = { position: r.position === null ? null : Number(r.position), aiOverview: Boolean(r.ai_overview), checkedOn: r.checked_on, top: r.top_results ?? [], features: serpFeatures(r.item_types), owned: serpFeatures(r.owned_features) };
    out.set(r.query, e);
  }
  return out;
}

export async function backlinkOverview() {
  const db = await getDb();
  const snaps = rowsOf<{ id: string; taken_at: string; summary: Record<string, number> }>(await db.execute(sql`select id, taken_at::text, summary from seo_backlink_snapshots order by taken_at desc limit 2`));
  const [cur, prev] = snaps;
  if (!cur) return null;
  const top = rowsOf<{ domain: string; rank: number | null; backlinks: number | null; first_seen: string | null; spam_score: number | null }>(
    await db.execute(sql`select domain, rank, backlinks, first_seen::text, spam_score from seo_referring_domains where snapshot_id = ${cur.id} order by rank desc nulls last, backlinks desc nulls last limit 100`),
  );
  const diff = async (a: string, b: string) =>
    rowsOf<{ domain: string; rank: number | null; backlinks: number | null }>(
      await db.execute(sql`select domain, rank, backlinks from seo_referring_domains d where snapshot_id = ${a} and not exists (select 1 from seo_referring_domains o where o.snapshot_id = ${b} and o.domain = d.domain) order by rank desc nulls last limit 100`),
    );
  return {
    takenAt: cur.taken_at,
    previousAt: prev?.taken_at ?? null,
    summary: cur.summary,
    previousSummary: prev?.summary ?? null,
    top,
    gained: prev ? await diff(cur.id, prev.id) : [],
    lost: prev ? await diff(prev.id, cur.id) : [],
  };
}
