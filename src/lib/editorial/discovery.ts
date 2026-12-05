import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { CallbackError } from "../seo-agent/callbacks";
import type { ContentGapRow } from "../seo-intel/keywords";
import { monthRequests, parseTopic, spikeOf, fetchDailyCounts, XApiError, xToken } from "../seo-intel/x-topics";
import { DEFAULT_DISCOVERY_SETTINGS, discoverySettingsSchema, usable, type DiscoverySettings, type XCapabilities, type XEndpoint } from "./discovery-policy";
import { filterPosts, getXCapabilities, recordRequests, searchRecent, summarizePosts, topicFingerprint, trendsByWoeid, usefulTrend, X_DISCOVERY_JOB } from "./x-api";

/**
 * Topic discovery (D-150): the web side of `editorial_discovery_flow` (seo-agent app/flows/editorial_discovery.py),
 * through the callback API. The flow fetches the content sources and reads their story clusters itself, asks here for
 * X trends and searches (the web app holds the token), Search Console gaps and content ideas, merges what is the same
 * story by meaning, and stores the result here as topic candidates. Ranking and selection are not here.
 *
 * Callbacks (lib/seo-agent/internal-server.ts):
 *   GET  /editorial/discovery/plan        settings, X token presence and capabilities, budget, open candidates
 *   POST /editorial/discovery/x           one X request (trends for a place, a search, or post counts), stored as a snapshot
 *   GET  /editorial/discovery/seo-signals Search Console gaps and content ideas
 *   POST /editorial/discovery/candidates  upsert the merged topics
 *   POST /editorial/discovery/finish      close the run's X request row
 */
export const DISCOVERY_SETTINGS_KEY = "editorial_discovery";

function merge(raw: unknown): DiscoverySettings {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<DiscoverySettings>;
  const merged = { ...DEFAULT_DISCOVERY_SETTINGS, ...v, x: { ...DEFAULT_DISCOVERY_SETTINGS.x, ...(v.x ?? {}) }, news: { ...DEFAULT_DISCOVERY_SETTINGS.news, ...(v.news ?? {}) }, seo: { ...DEFAULT_DISCOVERY_SETTINGS.seo, ...(v.seo ?? {}) } };
  const parsed = discoverySettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : { ...DEFAULT_DISCOVERY_SETTINGS };
}

export async function getDiscoverySettings(): Promise<DiscoverySettings> {
  const db = await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, DISCOVERY_SETTINGS_KEY));
  return merge(row?.value);
}

export class DiscoverySettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveDiscoverySettings(raw: unknown, actorId: string | null) {
  const parsed = discoverySettingsSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new DiscoverySettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  for (const q of parsed.data.x.queries) if (!parseTopic(q).query) throw new DiscoverySettingsError("The settings are not valid.", [`x.queries: "${q}" has no query`]);
  const before = await getDiscoverySettings();
  const after: DiscoverySettings = { ...parsed.data, x: { ...parsed.data.x, woeids: [...new Set(parsed.data.x.woeids)], queries: [...new Set(parsed.data.x.queries)] } };
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: DISCOVERY_SETTINGS_KEY, value: after, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: after, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after };
}

async function xEnv() {
  const rt = await import("../runtime-settings");
  return rt.effectiveEnv({ fresh: true });
}

const capabilityStates = (caps: XCapabilities | null) => Object.fromEntries(Object.entries(caps?.endpoints ?? {}).map(([k, v]) => [k, v?.state ?? "error"])) as Partial<Record<XEndpoint, string>>;

/** GET /editorial/discovery/plan */
export async function discoveryPlan(opts: { env?: Record<string, string | undefined>; now?: Date } = {}) {
  const db = await getDb();
  const settings = await getDiscoverySettings();
  const { getSeoSettings } = await import("../seo-intel/settings");
  const seo = await getSeoSettings();
  const env = opts.env ?? (await xEnv());
  const token = xToken(env);
  const caps = await getXCapabilities();
  const used = await monthRequests(db, opts.now ?? new Date());
  const cap = seo.x.monthlyRequestCap;
  const queries = [...settings.x.queries.map(parseTopic), ...(settings.x.useSpikeTopics ? seo.x.topics.map(parseTopic) : [])].filter((q, i, all) => all.findIndex((o) => o.query === q.query) === i);
  const [lastRun] = rowsOf<{ at: string | null }>(await db.execute(sql`select max(started_at) as at from seo_sync_jobs where job_type = 'editorial_discovery' and status in ('succeeded', 'partial')`));
  const now = opts.now ?? new Date();
  const since = settings.news.windowHours !== null ? new Date(now.getTime() - settings.news.windowHours * 3_600_000) : lastRun?.at ? new Date(lastRun.at) : null;
  // Open topics, so the flow can merge a new story into one it found before (the newest 500).
  const open = rowsOf<{ id: string; title: string; fingerprint: string }>(await db.execute(sql`select id, title, fingerprint from seo_topic_candidates where status in ('discovered', 'selected') order by last_seen_at desc limit 500`));
  // So the run can say why news found nothing (D-174).
  const [sources] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from news_sources where enabled and deleted_at is null`));
  return {
    enabled: settings.enabled,
    x: {
      configured: Boolean(token),
      capabilities: capabilityStates(caps),
      checkedAt: caps?.checkedAt ?? null,
      trends: usable(caps?.endpoints.trends_by_woeid),
      search: usable(caps?.endpoints.search_recent),
      counts: usable(caps?.endpoints.counts_recent),
      woeids: settings.x.woeids,
      queries,
      useSpikeTopics: settings.x.useSpikeTopics,
      spikeTopics: seo.x.topics.length,
      postsPerQuery: settings.x.postsPerQuery,
      monthlyRequestCap: cap,
      usedThisMonth: used,
      remainingThisMonth: cap === null ? null : Math.max(0, cap - used),
    },
    news: { enabled: settings.news.enabled, since: since ? since.toISOString() : null, sources: Number(sources?.n ?? 0) },
    seo: settings.seo,
    open,
    // Topic ranking (D-151): start selection (score, plan, calendar entries) when discovery has stored its topics.
    selectAfter: (await (await import("./ranking")).getRankingSettings()).selection.afterDiscovery,
  };
}

const xBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("trends"), runId: z.string().min(1).max(100), woeid: z.number().int().min(1) }),
  z.object({ kind: z.literal("search"), runId: z.string().min(1).max(100), label: z.string().trim().min(1).max(200), query: z.string().trim().min(1).max(512) }),
  z.object({ kind: z.literal("counts"), runId: z.string().min(1).max(100), label: z.string().trim().min(1).max(200), query: z.string().trim().min(1).max(512) }),
]);

const HTTP_BY_CODE: Record<XApiError["code"], { status: number; code: string }> = {
  off: { status: 409, code: "x_off" },
  auth: { status: 422, code: "x_auth" },
  quota: { status: 422, code: "x_quota" },
  rate_limited: { status: 429, code: "x_rate_limited" },
  bad_query: { status: 422, code: "x_bad_query" },
  api: { status: 502, code: "x_api" },
  network: { status: 503, code: "x_network" },
};

/**
 * POST /editorial/discovery/x — one X request for the discovery run, refused before it is sent when the monthly cap
 * would be crossed or the last probe found the endpoint closed. Stored as a trend snapshot; returns what the flow needs.
 */
export async function discoveryX(raw: unknown, deps: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; now?: Date } = {}) {
  const r = xBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = r.data;
  const db = await getDb();
  const settings = await getDiscoverySettings();
  if (!settings.enabled) throw new CallbackError("Topic discovery is switched off.", 409, "discovery_off");
  const token = xToken(deps.env ?? (await xEnv()));
  if (!token) throw new CallbackError("No X bearer token is set.", 409, "x_off");
  const caps = await getXCapabilities();
  const endpoint: XEndpoint = b.kind === "trends" ? "trends_by_woeid" : b.kind === "search" ? "search_recent" : "counts_recent";
  if (!usable(caps?.endpoints[endpoint])) throw new CallbackError(`X ${endpoint} is not open to this account (last check: ${caps?.endpoints[endpoint]?.state ?? "never checked"}). Check X access in Editorial calendar → Settings → Topic discovery.`, 409, "x_not_permitted");
  const { getSeoSettings } = await import("../seo-intel/settings");
  const cap = (await getSeoSettings()).x.monthlyRequestCap;
  if (cap !== null && (await monthRequests(db, deps.now ?? new Date())) >= cap) throw new CallbackError("X's monthly request cap is reached (Editorial calendar → Settings → X topic spikes).", 429, "x_budget");
  let sent = 0;
  const count = () => void (sent += 1);
  const f = deps.fetchImpl ?? fetch;
  try {
    if (b.kind === "trends") {
      const trends = await trendsByWoeid(token, b.woeid, f, count);
      const kept = trends.filter((t) => usefulTrend(t.name));
      await db.execute(sql`
        insert into seo_trend_snapshots (run_id, kind, query, woeid, items, post_count, sampled, filtered)
        values (${b.runId}, 'trends', ${`woeid:${b.woeid}`}, ${b.woeid}, ${JSON.stringify(kept)}::jsonb, ${kept.reduce((n, t) => n + (t.postCount ?? 0), 0)}, ${trends.length}, ${JSON.stringify({ promotional_or_empty: trends.length - kept.length })}::jsonb)`);
      return { kind: "trends" as const, woeid: b.woeid, trends: kept, dropped: trends.length - kept.length };
    }
    if (b.kind === "counts") {
      const days = await fetchDailyCounts(token, b.query, f, count);
      const spike = spikeOf(days, deps.now ?? new Date());
      await db.execute(sql`
        insert into seo_trend_snapshots (run_id, kind, query, label, items, post_count)
        values (${b.runId}, 'counts', ${b.query}, ${b.label}, ${JSON.stringify(days)}::jsonb, ${spike?.posts ?? null})`);
      return { kind: "counts" as const, label: b.label, query: b.query, day: spike?.day ?? null, posts: spike?.posts ?? null, baseline: spike?.baseline ?? null, velocity: spike?.ratio ?? null };
    }
    const { posts, authors } = await searchRecent(token, b.query, settings.x.postsPerQuery ?? 10, f, count);
    const { kept, dropped } = filterPosts(posts, authors, settings.x, deps.now ?? new Date());
    const summary = summarizePosts(kept);
    await db.execute(sql`
      insert into seo_trend_snapshots (run_id, kind, query, label, items, post_count, engagement, sampled, filtered)
      values (${b.runId}, 'search', ${b.query}, ${b.label}, ${JSON.stringify(summary.top)}::jsonb, ${kept.length}, ${JSON.stringify({ likes: summary.likes, reposts: summary.reposts, replies: summary.replies, quotes: summary.quotes, impressions: summary.impressions, hashtags: summary.hashtags })}::jsonb, ${posts.length}, ${JSON.stringify(dropped)}::jsonb)`);
    return { kind: "search" as const, label: b.label, query: b.query, sampled: posts.length, dropped, ...summary };
  } catch (e) {
    if (e instanceof XApiError) {
      const m = HTTP_BY_CODE[e.code];
      throw new CallbackError(e.message, m.status, m.code);
    }
    throw e;
  } finally {
    await recordRequests(db, X_DISCOVERY_JOB, b.runId, sent, "running").catch((err) => log.warn("x request not counted", { operation: "editorial_discovery", err }));
  }
}

/**
 * GET /editorial/discovery/seo-signals — Search Console gaps and content ideas, as the settings allow. `notes` says
 * why a source that is on found nothing; `errors` carries a failure, which the run reports instead of a silent 0 (D-174).
 */
export async function discoverySeoSignals() {
  const settings = await getDiscoverySettings();
  const db = await getDb();
  const notes: { gaps?: string; ideas?: string } = {};
  const errors: string[] = [];
  let gaps: ContentGapRow[] = [];
  if (settings.seo.contentGaps) {
    const kw = await import("../seo-intel/keywords");
    const p = kw.parseKwParams({ days: "28", limit: "50" });
    try {
      gaps = await kw.contentGaps(p);
      if (!gaps.length) notes.gaps = await kw.contentGapsEmptyReason(p).catch(() => "No Search Console gaps.");
    } catch (e) {
      errors.push(`Search Console gaps failed: ${(e as Error).message}`.slice(0, 300));
    }
  }
  const ideas = settings.seo.contentIdeas
    ? rowsOf<{ id: string; title: string; angle: string; target_query: string | null; score: number; source: string }>(await db.execute(sql`select id, title, angle, target_query, score, source from seo_content_ideas where status in ('new', 'saved') order by score desc, created_at desc limit 50`))
    : [];
  if (settings.seo.contentIdeas && !ideas.length) notes.ideas = "No content idea is waiting (new or saved): the Content ideas flow adds them on its schedule.";
  return {
    gaps: gaps.map((g) => ({ topic: g.parentTopic, queries: g.topQueries, impressions: g.impressions, clicks: g.clicks, bestPosition: g.bestPosition })),
    ideas: ideas.map((i) => ({ id: i.id, title: i.title, angle: i.angle, targetQuery: i.target_query, score: Number(i.score), source: i.source })),
    notes,
    errors,
  };
}

const sourceSchema = z.object({
  kind: z.enum(["x_trend", "x_search", "news", "gsc_gap", "content_idea"]),
  ref: z.string().max(300).optional(),
  title: z.string().max(300).optional(),
  url: z.string().max(2000).optional(),
  publisher: z.string().max(200).optional(),
  at: z.string().max(40).optional(),
});
const candidateSchema = z.object({
  /** An open candidate this topic is the same story as (the flow's semantic merge). */
  mergeInto: z.string().uuid().optional(),
  title: z.string().trim().min(3).max(300),
  summary: z.string().max(2000).default(""),
  keywords: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  category: z.string().max(60).nullable().optional(),
  timeSensitive: z.boolean().default(false),
  sources: z.array(sourceSchema).max(40).default([]),
  signals: z.record(z.string(), z.unknown()).default({}),
  siteMatch: z.object({ path: z.string().max(500), title: z.string().max(300).optional(), score: z.number() }).nullable().optional(),
});
const candidatesBody = z.object({ runId: z.string().min(1).max(100), candidates: z.array(candidateSchema).max(300) });

const sourceKey = (s: z.output<typeof sourceSchema>) => `${s.kind}:${s.url ?? s.ref ?? s.title ?? ""}`;
/** A Postgres text[] literal (same escaping as dataforseo.ts). */
const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;

/**
 * POST /editorial/discovery/candidates — store the run's topics. A topic the flow merged into an open candidate, or
 * with the same fingerprint as any earlier one, updates that row: its sources are joined, its signals replaced by the
 * newest (the previous values kept under `history`, last ten runs), seen_count + 1. A rejected or expired topic seen
 * again stays as it was decided; only its last_seen moves.
 */
export async function saveCandidates(raw: unknown) {
  const r = candidatesBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const { runId, candidates } = r.data;
  const db = await getDb();
  let created = 0;
  let updated = 0;
  for (const c of candidates) {
    const fp = topicFingerprint(c.title);
    const [existing] = rowsOf<{ id: string; sources: unknown; signals: Record<string, unknown> | null; status: string; keywords: string[] | string | null }>(
      c.mergeInto
        ? await db.execute(sql`select id, sources, signals, status, keywords from seo_topic_candidates where id = ${c.mergeInto}`)
        : await db.execute(sql`select id, sources, signals, status, keywords from seo_topic_candidates where fingerprint = ${fp}`),
    );
    if (existing) {
      const old = (Array.isArray(existing.sources) ? existing.sources : []) as z.output<typeof sourceSchema>[];
      const joined = [...old, ...c.sources.filter((s) => !old.some((o) => sourceKey(o) === sourceKey(s)))].slice(-40);
      const prev = (existing.signals ?? {}) as Record<string, unknown> & { history?: unknown[] };
      const { history: prevHistory, ...prevNow } = prev;
      const history = [...(Array.isArray(prevHistory) ? prevHistory : []), { runId: prev.runId ?? null, ...prevNow }].slice(-10);
      const signals = { ...c.signals, runId, history };
      const oldKeywords = Array.isArray(existing.keywords) ? existing.keywords : typeof existing.keywords === "string" ? existing.keywords.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : [];
      const keywords = [...new Set([...oldKeywords, ...c.keywords])].slice(0, 30);
      await db.execute(sql`
        update seo_topic_candidates set sources = ${JSON.stringify(joined)}::jsonb, signals = ${JSON.stringify(signals)}::jsonb,
          summary = case when ${c.summary} <> '' then ${c.summary} else summary end,
          keywords = ${textArray(keywords)}::text[],
          time_sensitive = time_sensitive or ${c.timeSensitive}, site_match = coalesce(${c.siteMatch ? JSON.stringify(c.siteMatch) : null}::jsonb, site_match),
          category = coalesce(category, ${c.category ?? null}), seen_count = seen_count + 1, last_seen_at = now(), last_run_id = ${runId}, updated_at = now()
        where id = ${existing.id}`);
      updated++;
      continue;
    }
    const inserted = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into seo_topic_candidates (fingerprint, title, summary, keywords, category, time_sensitive, sources, signals, site_match, first_run_id, last_run_id)
        values (${fp}, ${c.title}, ${c.summary}, ${textArray(c.keywords)}::text[], ${c.category ?? null}, ${c.timeSensitive},
          ${JSON.stringify(c.sources)}::jsonb, ${JSON.stringify({ ...c.signals, runId })}::jsonb, ${c.siteMatch ? JSON.stringify(c.siteMatch) : null}::jsonb, ${runId}, ${runId})
        on conflict (fingerprint) do nothing returning id`),
    );
    if (inserted.length) created++;
  }
  return { created, updated };
}

const finishBody = z.object({
  runId: z.string().min(1).max(100),
  status: z.enum(["succeeded", "partial", "failed", "skipped"]),
  topics: z.number().int().min(0).default(0),
  created: z.number().int().min(0).default(0),
  updated: z.number().int().min(0).default(0),
  error: z.string().max(500).nullable().optional(),
  counts: z.record(z.string(), z.number()).default({}),
  /** Why a source gave nothing, per source (x, news, gaps, ideas), in words (D-174). */
  notes: z
    .record(z.string().max(40), z.string().max(600))
    .refine((v) => Object.keys(v).length <= 12, "at most 12 notes")
    .default({}),
});

const FLOW_RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * How the flow run started (seo_flow_runs): a schedule's run is `schedule` / seo-agent, any other is `manual` with the
 * person who started it (as D-173 does for job flows). Unknown runs stay manual / seo-agent.
 */
async function runOrigin(db: Db, runId: string): Promise<{ trigger: "schedule" | "manual"; actor: string }> {
  if (!FLOW_RUN_ID.test(runId)) return { trigger: "manual", actor: "seo-agent" };
  const [row] = rowsOf<{ triggered_by: string | null; actor: string | null }>(await db.execute(sql`select triggered_by, actor from seo_flow_runs where run_id = ${runId.toLowerCase()}::uuid`));
  if (row?.triggered_by === "cron") return { trigger: "schedule", actor: "seo-agent" };
  return { trigger: "manual", actor: row?.actor?.trim() ? row.actor.trim().slice(0, 200) : "seo-agent" };
}

/** POST /editorial/discovery/finish — one seo_sync_jobs row for the run (status, counts, notes) and the X row closed. */
export async function discoveryFinish(raw: unknown, now = new Date()) {
  const r = finishBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = r.data;
  const db = await getDb();
  await recordRequests(db, X_DISCOVERY_JOB, b.runId, 0, b.status === "skipped" ? "skipped" : b.status).catch(() => {});
  const origin = await runOrigin(db, b.runId).catch(() => ({ trigger: "manual" as const, actor: "seo-agent" }));
  await db.execute(sql`
    insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, api_requests, error, correlation_id, actor, detail)
    values ('editorial_discovery', ${origin.trigger}, ${b.status}, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz, ${b.created + b.updated}, 0, ${b.error ?? null}, ${b.runId}, ${origin.actor},
      ${JSON.stringify({ via: "editorial_discovery_flow", topics: b.topics, created: b.created, updated: b.updated, counts: b.counts, ...(Object.keys(b.notes).length ? { notes: b.notes } : {}) })}::jsonb)`);
  return { ok: true, usedThisMonth: await monthRequests(db, now) };
}

export type TopicCandidate = {
  id: string;
  title: string;
  summary: string;
  status: string;
  timeSensitive: boolean;
  sources: z.output<typeof sourceSchema>[];
  signals: Record<string, unknown>;
  seenCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  score: number | null;
  calendarId: string | null;
  explanation: string | null;
  /** Topic validation (D-161): the gate's last verdict, and the recommendation a routed topic became. */
  validation: {
    outcome?: string;
    reason?: string;
    target?: { path?: string; articleId?: string | null } | null;
    override?: { by: string; at: string; reason: string };
    /** D-162: what the Topic validation crew found. */
    research?: { outcome?: string; reason?: string; facts?: string[]; caveats?: string[]; runId?: string };
  } | null;
  recommendationId: string | null;
};

/** The newest candidates (for the calendar's discovery views and tests). */
export async function listCandidates(opts: { status?: string; limit?: number } = {}, db?: Db): Promise<TopicCandidate[]> {
  db ??= await getDb();
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select * from seo_topic_candidates ${opts.status ? sql`where status = ${opts.status}` : sql``} order by last_seen_at desc limit ${opts.limit ?? 200}`),
  );
  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.title),
    summary: String(r.summary ?? ""),
    status: String(r.status),
    timeSensitive: Boolean(r.time_sensitive),
    sources: (Array.isArray(r.sources) ? r.sources : []) as z.output<typeof sourceSchema>[],
    signals: (r.signals ?? {}) as Record<string, unknown>,
    seenCount: Number(r.seen_count),
    firstSeenAt: new Date(String(r.first_seen_at)).toISOString(),
    lastSeenAt: new Date(String(r.last_seen_at)).toISOString(),
    score: r.score === null || r.score === undefined ? null : Number(r.score),
    calendarId: (r.calendar_id as string | null) ?? null,
    explanation: (r.explanation as string | null) ?? null,
    validation: (r.validation as TopicCandidate["validation"]) ?? null,
    recommendationId: (r.recommendation_id as string | null) ?? null,
  }));
}
