import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { SkipRun, type RunContext, type RunOutcome } from "./jobs";
import type { SeoSettings } from "./settings";

/**
 * X topic spikes (D-140, docs/seo/X_TOPICS.md): which of the publication's topics people suddenly post about on X.
 *
 * Once a day (Settings → Search & SEO → Data sources → X topic spikes) the job asks X how many posts matched each
 * topic's search query on each of the last seven days (X API v2 `GET /2/tweets/counts/recent`, `granularity=day`, one
 * request per topic, billed per request). The latest complete UTC day is compared with the median of the complete days
 * before it; when that ratio reaches the owner's spike ratio (and the day has at least the owner's minimum posts), the
 * topic becomes an unscheduled idea on the editorial calendar (calendar-auto.ts, source "x"). Nothing is drafted,
 * scheduled or published here, and no post text is read: counts only.
 *
 * The bearer token is the runtime setting X_BEARER_TOKEN (Settings → Integrations → X API, sealed in the database, or
 * the deployment's environment). Every request sent is counted on the job row (api_requests) and capped by
 * `x.monthlyRequestCap` when the owner sets one: a run stops before a request that would cross it.
 */
export const X_JOB_TYPE = "x_topic_counts";
const COUNTS_URL = "https://api.x.com/2/tweets/counts/recent";
const DAY_MS = 86_400_000;

/** One line of the topics setting: "Label | query", or just the query (then it is its own label). */
export type XTopic = { label: string; query: string };

export function parseTopic(line: string): XTopic {
  const i = line.indexOf("|");
  if (i < 0) return { label: line.trim(), query: line.trim() };
  const query = line.slice(i + 1).trim();
  return { label: line.slice(0, i).trim() || query, query };
}

export type DayCount = { start: string; end: string; posts: number };
export type DaySpike = { day: string; posts: number; baseline: number | null; ratio: number | null };

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * The latest complete UTC day against the median of the complete days before it (X's first and last buckets are
 * partial days and are left out). Null when X returned no complete day; baseline and ratio are null when there is
 * only one. A quiet baseline counts as 1 post a day, so a topic going from 0 to 40 posts has ratio 40.
 */
export function spikeOf(buckets: DayCount[], now: Date): DaySpike | null {
  const complete = buckets
    .filter((b) => Date.parse(b.end) - Date.parse(b.start) === DAY_MS && Date.parse(b.end) <= now.getTime())
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const latest = complete.at(-1);
  if (!latest) return null;
  const before = complete.slice(0, -1).map((b) => b.posts);
  const baseline = before.length ? median(before) : null;
  const ratio = baseline === null ? null : Math.round((latest.posts / Math.max(baseline, 1)) * 100) / 100;
  return { day: latest.start.slice(0, 10), posts: latest.posts, baseline, ratio };
}

/** A spike only once the owner has set a spike ratio; the minimum posts apply only when set. */
export function isSpike(s: DaySpike, x: SeoSettings["x"]): boolean {
  return x.spikeRatio !== null && s.ratio !== null && s.ratio >= x.spikeRatio && (x.minPosts === null || s.posts >= x.minPosts);
}

export class XApiError extends Error {
  constructor(
    message: string,
    readonly code: "auth" | "quota" | "rate_limited" | "bad_query" | "api" | "network",
  ) {
    super(message);
  }
}

export function xToken(env: Record<string, string | undefined>): string | null {
  return env.X_BEARER_TOKEN?.trim() || null;
}

/** X's own words for a refused request (never the token): errors[0].message, else detail or title. */
async function reason(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { errors?: { message?: string }[]; detail?: string; title?: string } | null;
  return String(body?.errors?.[0]?.message ?? body?.detail ?? body?.title ?? `HTTP ${res.status}`).slice(0, 200);
}

/**
 * Posts per UTC day matching `query` over the last seven days: one request. `sent` is called once the request reached
 * X (whatever the answer), so the monthly count includes refused requests too.
 */
export async function fetchDailyCounts(token: string, query: string, fetchImpl: typeof fetch = fetch, sent: () => void = () => {}): Promise<DayCount[]> {
  let res: Response;
  try {
    res = await fetchImpl(`${COUNTS_URL}?${new URLSearchParams({ query, granularity: "day" })}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new XApiError(`X request failed: ${(e as Error).message}`.slice(0, 300), "network");
  }
  sent();
  if (res.status === 401 || res.status === 403) throw new XApiError(`X refused the bearer token (HTTP ${res.status}): ${await reason(res)}`, "auth");
  if (res.status === 402) throw new XApiError(`X: no credits left on the developer account (console.x.com → Billing): ${await reason(res)}`, "quota");
  if (res.status === 429) throw new XApiError(`X: rate limit or spending limit reached (HTTP 429): ${await reason(res)}`, "rate_limited");
  if (res.status === 400) throw new XApiError(`X did not accept the query: ${await reason(res)}`, "bad_query");
  if (!res.ok) throw new XApiError(`X HTTP ${res.status}: ${await reason(res)}`, "api");
  const body = (await res.json().catch(() => null)) as { data?: { start: string; end: string; tweet_count?: number }[] } | null;
  if (!body) throw new XApiError("X answered with something that is not JSON.", "api");
  return (body.data ?? []).map((b) => ({ start: b.start, end: b.end, posts: Number(b.tweet_count ?? 0) }));
}

/** Requests the X job sent this calendar month (UTC), from the job rows. */
export async function monthRequests(db: Db, now = new Date()): Promise<number> {
  const month = `${now.toISOString().slice(0, 7)}-01`;
  const [r] = rowsOf<{ n: number | null }>(await db.execute(sql`select sum(api_requests)::int as n from seo_sync_jobs where job_type = ${X_JOB_TYPE} and started_at >= ${month}::date`));
  return Number(r?.n ?? 0);
}

export type TopicResult = { topic: string; query: string; day: string | null; posts: number | null; baseline: number | null; ratio: number | null; spike: boolean };

async function save(db: Db, t: XTopic, s: DaySpike, spike: boolean, days: DayCount[]) {
  await db.execute(sql`
    insert into seo_x_topic_counts (topic, query, day, posts, baseline, ratio, spike, days)
    values (${t.label}, ${t.query}, ${s.day}::date, ${s.posts}, ${s.baseline}, ${s.ratio}, ${spike}, ${JSON.stringify(days)}::jsonb)
    on conflict (topic, day) do update set query = excluded.query, posts = excluded.posts, baseline = excluded.baseline, ratio = excluded.ratio,
      spike = excluded.spike, days = excluded.days, checked_at = now()`);
}

/** The scheduled (or "Run now") job: count every topic, store the result, add calendar ideas for spikes. */
export async function runXTopicCounts(ctx: RunContext): Promise<RunOutcome> {
  const x = ctx.settings.x;
  if (!x.enabled) throw new SkipRun("X topic spikes are switched off (Settings → Search & SEO → Data sources).", "disabled");
  const topics = x.topics.map(parseTopic);
  if (!topics.length) throw new SkipRun("No X topics are set (Settings → Search & SEO → Data sources → X topic spikes).", "no_topics");
  const env = ctx.deps.env ?? (await (await import("../runtime-settings")).effectiveEnv());
  const token = xToken(env);
  if (!token) throw new SkipRun("The X bearer token is not set (Settings → Integrations → X API, or X_BEARER_TOKEN).", "not_configured");
  let room = topics.length;
  if (x.monthlyRequestCap !== null) {
    const used = await monthRequests(ctx.db, ctx.now);
    room = Math.min(topics.length, Math.max(0, x.monthlyRequestCap - used));
    if (room === 0) throw new SkipRun(`The monthly cap of ${x.monthlyRequestCap} X requests is reached (${used} sent this month).`, "budget");
  }
  const fetchImpl = ctx.deps.fetchImpl ?? fetch;
  const results: TopicResult[] = [];
  const refused: { topic: string; error: string }[] = [];
  let stopped: XApiError | null = null;
  for (const t of topics.slice(0, room)) {
    try {
      const days = await fetchDailyCounts(token, t.query, fetchImpl, () => void ctx.stats.apiRequests++);
      const s = spikeOf(days, ctx.now);
      if (!s) {
        results.push({ topic: t.label, query: t.query, day: null, posts: null, baseline: null, ratio: null, spike: false });
        continue;
      }
      const spike = isSpike(s, x);
      await save(ctx.db, t, s, spike, days);
      results.push({ topic: t.label, query: t.query, ...s, spike });
    } catch (e) {
      if (!(e instanceof XApiError)) throw e;
      if (e.code === "bad_query") {
        refused.push({ topic: t.label, error: e.message });
        continue;
      }
      // The token, the credits or X itself: every later topic would fail the same way.
      stopped = e;
      break;
    }
    await ctx.heartbeat();
  }
  const spikes = results.filter((r) => r.spike && r.day !== null && r.posts !== null);
  const ideas = spikes.length
    ? await (await import("./calendar-auto")).addXSpikeIdeas(
        ctx.db,
        spikes.map((r) => ({ topic: r.topic, query: r.query, day: r.day!, posts: r.posts!, baseline: r.baseline, ratio: r.ratio })),
      )
    : 0;
  const notChecked = topics.length - room;
  const detail = { topics: results, refused, spikes: spikes.length, ideas, requests: ctx.stats.apiRequests, notChecked };
  if (stopped && results.length === 0 && refused.length === 0) return { status: "failed", rows: 0, error: stopped.message, errorCode: stopped.code, detail };
  const problems = [stopped?.message, refused.length ? `${refused.length} topic(s) refused by X; see the job detail.` : null, notChecked ? `${notChecked} topic(s) not checked: the monthly request cap.` : null].filter(Boolean);
  return problems.length
    ? { status: "partial", rows: results.length, error: problems.join(" "), errorCode: stopped?.code ?? (refused.length ? "bad_query" : "budget"), detail }
    : { status: "succeeded", rows: results.length, detail };
}

export type XTopicRow = { topic: string; query: string; day: string; posts: number; baseline: number | null; ratio: number | null; spike: boolean; checkedAt: string };

/** The latest stored day of each topic checked in the last 14 days, spikes first. */
export async function latestXCounts(db: Db): Promise<XTopicRow[]> {
  const rows = rowsOf<{ topic: string; query: string; day: string; posts: number; baseline: number | null; ratio: number | null; spike: boolean; checked_at: string }>(
    await db.execute(sql`
      select distinct on (topic) topic, query, day::text, posts, baseline, ratio, spike, checked_at::text
      from seo_x_topic_counts where day > current_date - 14 order by topic, day desc`),
  );
  return rows
    .map((r) => ({ topic: r.topic, query: r.query, day: r.day, posts: Number(r.posts), baseline: r.baseline === null ? null : Number(r.baseline), ratio: r.ratio === null ? null : Number(r.ratio), spike: Boolean(r.spike), checkedAt: r.checked_at }))
    .sort((a, b) => Number(b.spike) - Number(a.spike) || (b.ratio ?? 0) - (a.ratio ?? 0));
}

/** For Settings → Search & SEO → Search Console & GA4 (the X card). */
export async function xStatus(s: SeoSettings) {
  const db = await getDb();
  const env = await (await import("../runtime-settings")).effectiveEnv();
  const [last] = rowsOf<{ status: string; finished_at: string | null; error: string | null }>(
    await db.execute(sql`select status, finished_at::text, error from seo_sync_jobs where job_type = ${X_JOB_TYPE} order by started_at desc limit 1`),
  );
  return {
    enabled: s.x.enabled,
    token: Boolean(xToken(env)),
    topics: s.x.topics.length,
    hourUtc: s.x.hourUtc,
    spikeRatio: s.x.spikeRatio,
    cap: s.x.monthlyRequestCap,
    used: await monthRequests(db),
    lastRun: last ?? null,
    latest: await latestXCounts(db),
  };
}
