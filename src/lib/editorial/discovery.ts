import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { CallbackError } from "../seo-agent/callbacks";
import type { ContentGapRow } from "../seo-intel/keywords";
import { monthRequests, parseTopic, spikeOf, fetchDailyCounts, XApiError, xToken } from "../seo-intel/x-topics";
import { decisionCounts, decisionsFor, recordDecisions } from "./discovery-decisions";
import { discoveryDecisionSchema, SOURCE_OF_KIND, type DiscoveryDecision, type DiscoveryDecisionInput } from "./discovery-decisions-policy";
import { discoveryFunnelSchema } from "./discovery-funnel-policy";
import { discoveryLedgerSchema } from "./discovery-ledger";
import { bestOverlap, INTENT_VERSION, intentSignature, type IntentSignature } from "./intent";
import { DEFAULT_DISCOVERY_SETTINGS, DISCOVERY_SOURCES, discoverySettingsSchema, usable, type DiscoverySettings, type DiscoverySource, type XCapabilities, type XEndpoint } from "./discovery-policy";
import { filterPosts, getXCapabilities, recordRequests, searchRecent, summarizePosts, topicFingerprint, trendsByWoeid, usefulTrend, X_DISCOVERY_JOB } from "./x-api";

/**
 * Topic discovery (D-150, D-178): the web side of `find_content_topics_flow` (seo-agent app/flows/find_content_topics.py),
 * through the callback API. The flow fetches the content sources and reads their story clusters itself, asks here for
 * X trends and searches (the web app holds the token), Search Console gaps and content ideas, merges what is the same
 * story by meaning, and stores the result here as topic candidates (status new, validation_status new). Validation,
 * ranking and scheduling are not here (lib/editorial/topic-flows.ts). The flow runs every hour; each source is asked
 * only when it is due (its interval, a back-off after failures: seo_discovery_sources).
 *
 * Callbacks (lib/seo-agent/internal-server.ts):
 *   GET  /editorial/discovery/plan        settings, X token presence and capabilities, budget, open candidates
 *   POST /editorial/discovery/x           one X request (trends for a place, a search, or post counts), stored as a snapshot
 *   GET  /editorial/discovery/seo-signals Search Console gaps and content ideas
 *   POST /editorial/discovery/candidates  upsert the merged topics
 *   POST /editorial/discovery/dataforseo  DataForSEO keyword ideas for the seed keywords (D-178)
 *   POST /editorial/discovery/finish      each source's outcome and next due time; the run's history row
 */
export const DISCOVERY_SETTINGS_KEY = "editorial_discovery";

function definedProps(obj: unknown): Record<string, unknown> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  return Object.fromEntries(Object.entries(obj).filter(([, val]) => val !== undefined));
}

export function merge(raw: unknown): DiscoverySettings {
  const v = definedProps(raw) as Partial<DiscoverySettings>;
  const merged = {
    ...DEFAULT_DISCOVERY_SETTINGS,
    ...v,
    x: { ...DEFAULT_DISCOVERY_SETTINGS.x, ...definedProps(v.x) },
    news: { ...DEFAULT_DISCOVERY_SETTINGS.news, ...definedProps(v.news) },
    seo: { ...DEFAULT_DISCOVERY_SETTINGS.seo, ...definedProps(v.seo) },
    dataforseo: { ...DEFAULT_DISCOVERY_SETTINGS.dataforseo, ...definedProps(v.dataforseo) },
    intervals: { ...DEFAULT_DISCOVERY_SETTINGS.intervals, ...definedProps(v.intervals) },
  };
  const parsed = discoverySettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : { ...DEFAULT_DISCOVERY_SETTINGS };
}

export async function getDiscoveryConfig(db?: Db) {
  const connection = db ?? (await getDb());
  const [row] = await connection.select().from(schema.setting).where(eq(schema.setting.key, DISCOVERY_SETTINGS_KEY));
  const raw = definedProps(row?.value);
  return { settings: merge(raw), seedRefreshId: typeof raw.seedRefreshId === "string" ? raw.seedRefreshId : null };
}

export async function getDiscoverySettings(): Promise<DiscoverySettings> {
  return (await getDiscoveryConfig()).settings;
}

const normalizedSeeds = (seeds: string[]) => [...new Set(seeds.map((seed) => seed.trim().toLowerCase().replace(/\s+/g, " ")))];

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
  const after: DiscoverySettings = {
    ...parsed.data,
    x: { ...parsed.data.x, woeids: [...new Set(parsed.data.x.woeids)], queries: [...new Set(parsed.data.x.queries)] },
    dataforseo: { ...parsed.data.dataforseo, seeds: normalizedSeeds(parsed.data.dataforseo.seeds) },
  };
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${DISCOVERY_SETTINGS_KEY})::bigint)`);
    const [row] = await tx.select().from(schema.setting).where(eq(schema.setting.key, DISCOVERY_SETTINGS_KEY)).for("update");
    const raw = definedProps(row?.value);
    const before = merge(raw);
    const changed = JSON.stringify(normalizedSeeds(before.dataforseo.seeds).sort()) !== JSON.stringify([...after.dataforseo.seeds].sort());
    const now = new Date();
    const seedRefreshId = changed ? randomUUID() : raw.seedRefreshId;
    const value = { ...after, ...(after.dataforseo.seeds.length && typeof seedRefreshId === "string" ? { seedRefreshId } : {}) };
    await tx.insert(schema.setting).values({ key: DISCOVERY_SETTINGS_KEY, value, updatedBy: actorId })
      .onConflictDoUpdate({ target: schema.setting.key, set: { value, updatedBy: actorId, updatedAt: now } });
    return { before, after };
  });
}

async function xEnv() {
  const rt = await import("../runtime-settings");
  return rt.effectiveEnv({ fresh: true });
}

const capabilityStates = (caps: XCapabilities | null) => Object.fromEntries(Object.entries(caps?.endpoints ?? {}).map(([k, v]) => [k, v?.state ?? "error"])) as Partial<Record<XEndpoint, string>>;

// --- Per-source rate limits and failure isolation (D-178) ---------------------------------------------------------

/** Minutes a source waits after `failures` failures in a row before it is asked again: 1, 2, 4 … at most 6 hours. */
export function backoffMinutes(failures: number): number {
  return failures <= 0 ? 0 : Math.min(2 ** (failures - 1), 360);
}

/** How early a source may be asked ahead of its interval so that an hourly flow never slips a whole hour (see sourceDue). */
export const DUE_GRACE_MINUTES = 5;

type SourceStateRow = { source: string; last_attempt_at: string | null; last_success_at: string | null; last_status: string | null; last_error: string | null; last_note: string | null; last_found: number | null; consecutive_failures: number; next_due_at: string | null };
export type SourceDue = { due: boolean; reason: string | null; nextDueAt: string | null; failures: number; lastStatus: string | null; lastAttemptAt: string | null; lastError: string | null };

/**
 * Whether a source may be asked on a scheduled run (pure):
 * - an explicit `null` interval is never due on scheduled runs (still runnable via manual Run now / `force: true`);
 * - when an interval is set and `last_attempt_at` is recorded (including legacy rows where `next_due_at` is NULL),
 *   the effective next due time respects `max(intervalMinutes, backoffMinutes(failures))` from `last_attempt_at`;
 * - a source is due up to DUE_GRACE_MINUTES (at most a tenth of the wait) early, so an hourly run does not slip an hour;
 * - otherwise falls back to `next_due_at`, or `due: true` when the source has never been asked.
 */
export function sourceDue(
  state: Pick<SourceStateRow, "next_due_at" | "consecutive_failures" | "last_status" | "last_attempt_at" | "last_error"> | undefined,
  now: Date,
  intervalMinutes: number | null,
  seedRefreshId: string | null = null,
): SourceDue {
  const failures = Number(state?.consecutive_failures ?? 0);
  const lastAttempt = state?.last_attempt_at ? new Date(state.last_attempt_at) : null;
  const lastAttemptAt = lastAttempt ? lastAttempt.toISOString() : null;
  if (intervalMinutes === null) {
    return {
      due: false,
      reason: "No interval set (skipped on scheduled runs; set a rate limit in Topic discovery or use Run now).",
      nextDueAt: null,
      failures,
      lastStatus: state?.last_status ?? null,
      lastAttemptAt,
      lastError: state?.last_error ?? null,
    };
  }
  if (seedRefreshId) {
    const next = failures > 0 && lastAttempt ? new Date(lastAttempt.getTime() + backoffMinutes(failures) * 60_000) : null;
    const due = !next || next <= now;
    return {
      due,
      reason: due ? "Seed keywords changed; eligible on the next scheduled run." : `Seed keywords changed; waiting for retry backoff until ${next?.toISOString()}.`,
      nextDueAt: due ? null : next?.toISOString() ?? null,
      failures, lastStatus: state?.last_status ?? null, lastAttemptAt, lastError: state?.last_error ?? null,
    };
  }
  const wait = failures > 0 ? Math.max(intervalMinutes, backoffMinutes(failures)) : intervalMinutes;
  const inferred = lastAttempt ? new Date(lastAttempt.getTime() + wait * 60_000) : null;
  const stored = state?.next_due_at ? new Date(state.next_due_at) : null;
  const next = inferred ?? stored;
  const base = { nextDueAt: next ? next.toISOString() : null, failures, lastStatus: state?.last_status ?? null, lastAttemptAt, lastError: state?.last_error ?? null };
  // The flow runs hourly, a few seconds into the hour: a source asked at 13:00:03 is 59m57s old at 14:00:00 and would wait
  // until 15:00 for a 60-minute interval. Due a little early instead (at most 5 minutes, and never more than a tenth of
  // the wait, so a short interval still means what it says).
  const graceMs = Math.min(DUE_GRACE_MINUTES, wait / 10) * 60_000;
  if (!next || next.getTime() - graceMs <= now.getTime()) return { ...base, due: true, reason: null };
  const at = `${next.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const reason = failures > 0 ? `Waiting until ${at} after ${failures} failure${failures === 1 ? "" : "s"} in a row${state?.last_error ? ` (last: ${state.last_error.slice(0, 200)})` : ""}.` : `Not due until ${at} (its interval in Topic discovery).`;
  return { ...base, due: false, reason };
}

/** A provider's own refusal of further requests for now: rate limits, quotas, spending caps (Phase 04). */
const PROVIDER_RESTRICTION = /rate.?limit|too many requests|\b429\b|quota|budget|usage cap|monthly cap|x_rate_limited|x_quota|x_budget/i;

/**
 * Whether a source is held back by its provider (Phase 04): its last failure was the provider refusing more requests
 * (a rate limit, quota or spending cap) and the back-off after it has not passed. Run now (force) asks every source
 * that is on whatever its interval, but not one its provider has asked to wait: the reason says until when. Pure.
 */
export function providerRestriction(state: Pick<SourceStateRow, "consecutive_failures" | "last_attempt_at" | "last_error"> | undefined, now: Date): string | null {
  const failures = Number(state?.consecutive_failures ?? 0);
  if (failures <= 0 || !state?.last_attempt_at || !state.last_error || !PROVIDER_RESTRICTION.test(state.last_error)) return null;
  const until = new Date(new Date(state.last_attempt_at).getTime() + backoffMinutes(failures) * 60_000);
  if (until <= now) return null;
  return `Its provider asked to wait (last: ${state.last_error.slice(0, 200)}); not asked until ${until.toISOString().slice(0, 16).replace("T", " ")} UTC, also on Run now.`;
}

export async function sourceStates(db: Db): Promise<Map<string, SourceStateRow>> {
  return new Map(rowsOf<SourceStateRow>(await db.execute(sql`select * from seo_discovery_sources`)).map((r) => [r.source, r]));
}

/** GET /editorial/discovery/plan */
export async function discoveryPlan(opts: { env?: Record<string, string | undefined>; now?: Date } = {}) {
  const db = await getDb();
  const { settings, seedRefreshId } = await getDiscoveryConfig(db);
  const { getSeoSettings } = await import("../seo-intel/settings");
  const seo = await getSeoSettings();
  const env = opts.env ?? (await xEnv());
  const token = xToken(env);
  const caps = await getXCapabilities();
  const now = opts.now ?? new Date();
  const used = await monthRequests(db, now);
  const cap = seo.x.monthlyRequestCap;
  const queries = [...settings.x.queries.map(parseTopic), ...(settings.x.useSpikeTopics ? seo.x.topics.map(parseTopic) : [])].filter((q, i, all) => all.findIndex((o) => o.query === q.query) === i);
  // Stories since the content sources were last read successfully (or the owner's window).
  const states = await sourceStates(db);
  const lastNews = states.get("news")?.last_success_at ?? null;
  const since = settings.news.windowHours !== null ? new Date(now.getTime() - settings.news.windowHours * 3_600_000) : lastNews ? new Date(lastNews) : null;
  // Topics the flow merges a new story into instead of storing it again: every topic not rejected or expired, newest 500.
  const open = rowsOf<{ id: string; title: string; fingerprint: string }>(await db.execute(sql`select id, title, fingerprint from seo_topic_candidates where status in ('new', 'scheduled') order by last_seen_at desc limit 500`));
  // So the run can say why news found nothing (D-174).
  const [newsSources] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from news_sources where enabled and deleted_at is null`));
  const { dfsCredentials, monthSpend } = await import("../seo-intel/dataforseo");
  const dfsLeft = seo.dataforseo.monthlyBudgetUsd - (await monthSpend(db, now));
  const dfsWhyOff = !settings.dataforseo.seeds.length
    ? "No seed keywords are set (Topic discovery → DataForSEO)."
    : settings.intervals.dataforseo === null
      ? "DataForSEO is asked only when its interval is set (Topic discovery → Rate limits)."
      : !seo.dataforseo.enabled
        ? "DataForSEO is switched off (Settings → Integrations → DataForSEO)."
        : !dfsCredentials(env)
          ? "DataForSEO credentials are not configured (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD)."
          : dfsLeft <= 0
            ? `DataForSEO's monthly budget of $${seo.dataforseo.monthlyBudgetUsd} is used up.`
            : null;
  const due = Object.fromEntries(
    DISCOVERY_SOURCES.map((k) => [k, { ...sourceDue(states.get(k), now, settings.intervals[k], k === "dataforseo" && dfsWhyOff === null ? seedRefreshId : null), restricted: providerRestriction(states.get(k), now) }]),
  ) as Record<DiscoverySource, SourceDue & { restricted: string | null }>;
  return {
    enabled: settings.enabled,
    now: now.toISOString(),
    // Which sources may be asked in this run (D-178): the flow skips the others and says why.
    sources: due,
    intervals: settings.intervals,
    seedRefreshId,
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
    dataforseo: { enabled: dfsWhyOff === null, why: dfsWhyOff, seeds: settings.dataforseo.seeds, maxIdeas: settings.dataforseo.maxIdeas },
    news: { enabled: settings.news.enabled, since: since ? since.toISOString() : null, sources: Number(newsSources?.n ?? 0) },
    seo: settings.seo,
    open,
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
  if (!usable(caps?.endpoints[endpoint])) throw new CallbackError(`X ${endpoint} is not open to this account (last check: ${caps?.endpoints[endpoint]?.state ?? "never checked"}). Check X access in Editorial → Editorial Settings → Discovery → Topic Discovery.`, 409, "x_not_permitted");
  const { getSeoSettings } = await import("../seo-intel/settings");
  const cap = (await getSeoSettings()).x.monthlyRequestCap;
  if (cap !== null && (await monthRequests(db, deps.now ?? new Date())) >= cap) throw new CallbackError("X's monthly request cap is reached (Editorial → Editorial Settings → Discovery → Topic Discovery → X topic spikes).", 429, "x_budget");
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
    ? rowsOf<{ id: string; title: string; angle: string; target_query: string | null; score: number; source: string }>(
        await db.execute(sql`
          select i.id, i.title, i.angle, i.target_query, i.score, i.source
          from seo_content_ideas i
          where i.status in ('new', 'saved')
            and not exists (
              select 1 from seo_topic_source_items s
              where s.source = 'content_idea' and s.item_key = i.id::text
            )
          order by i.score desc, i.created_at desc
          limit 50`),
      )
    : [];
  if (settings.seo.contentIdeas && !ideas.length) {
    const [waiting] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_content_ideas where status in ('new', 'saved')`));
    const n = Number(waiting?.n ?? 0);
    notes.ideas =
      n > 0
        ? n === 1
          ? "1 waiting content idea has already been imported into Topics."
          : `All ${n} waiting content ideas have already been imported into Topics.`
        : "No content idea is waiting (new or saved): the Content ideas flow adds them on its schedule.";
  }
  return {
    gaps: gaps.map((g) => ({ topic: g.parentTopic, queries: g.topQueries, impressions: g.impressions, clicks: g.clicks, bestPosition: g.bestPosition })),
    ideas: ideas.map((i) => ({ id: i.id, title: i.title, angle: i.angle, targetQuery: i.target_query, score: Number(i.score), source: i.source })),
    notes,
    errors,
  };
}

const SOURCE_KINDS = ["x_trend", "x_search", "news", "gsc_gap", "content_idea", "dataforseo"] as const;
const sourceSchema = z.object({
  kind: z.enum(SOURCE_KINDS),
  ref: z.string().max(300).optional(),
  title: z.string().max(300).optional(),
  url: z.string().max(2000).optional(),
  publisher: z.string().max(200).optional(),
  /** When the source published or measured it (ISO 8601), when it says. */
  at: z.string().max(40).optional(),
});
const candidateSchema = z.object({
  /** KAN-169: the flow's key for this raw candidate in its run; the candidate's decision is recorded under it. */
  candidateKey: z.string().trim().min(1).max(600).optional(),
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

type Source = z.output<typeof sourceSchema>;
const sourceKey = (s: Source) => `${s.kind}:${s.url ?? s.ref ?? s.title ?? ""}`;
/** A Postgres text[] literal (same escaping as dataforseo.ts). */
const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;

/** A URL without tracking parameters, fragment, "www." or a trailing slash, so the same article is one item. */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$|ref$|ref_src$|mc_)/i.test(k)) u.searchParams.delete(k);
    const host = u.host.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "") || "/";
    const q = u.searchParams.toString();
    return `${u.protocol}//${host}${path}${q ? `?${q}` : ""}`;
  } catch {
    return raw.trim();
  }
}

const normText = (t: string) => t.toLowerCase().replace(/#/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The item a source entry stands for, the same in every run (pure): a news story cluster by its id, an X search by its
 * query, a trend by place and name, a Search Console gap by its topic, a content idea by its id, a DataForSEO keyword
 * by itself; anything else by its URL, else its title.
 */
export function itemKey(s: Source): string {
  const ref = (s.ref ?? "").trim();
  const k =
    s.kind === "x_trend" ? `${ref}|${normText(s.title ?? "")}`
    : s.kind === "gsc_gap" || s.kind === "dataforseo" ? normText(ref || s.title || "")
    : ref || (s.url ? normalizeUrl(s.url) : normText(s.title ?? ""));
  return k.slice(0, 600);
}

/** When a source item was published or measured, when it says (else null). */
const atOf = (s: Source) => {
  if (!s.at) return null;
  const d = new Date(s.at);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

type Dropped = { published: number; covered: number; known: number };

/**
 * POST /editorial/discovery/candidates — store one run's topics, idempotently (D-178):
 * - every source item is recorded once (seo_topic_source_items); an item seen before leads to the topic it became;
 * - a topic the flow merged into an open one, with the same fingerprint as an earlier one, or with an item seen before
 *   updates that topic: its sources are joined, its signals replaced by the newest (the previous ones kept under
 *   `history`, last ten runs), seen_count + 1 — once per run, so a retried request changes nothing more;
 * - a genuinely new topic is stored as status new, validation_status new, unless it repeats an open calendar entry or an
 *   article published or scheduled in the last year, or the site already covers it (not time-sensitive): those are
 *   dropped (counted, their items recorded so they are not looked at again).
 * A rejected or expired topic seen again stays as it was decided; only its last_seen moves.
 * D-196: a dropped topic (repeat or covered) is kept too, as rejected / invalid with the reason (Topics → Invalid).
 * KAN-169 (D-378): one transaction, and every candidate that carries a candidateKey gets exactly one decision
 * (seo_discovery_decisions, idempotent on run and key), returned as `decisions`: the first one recorded, so a replayed
 * request returns what the first one decided.
 */
export async function saveCandidates(raw: unknown) {
  const r = candidatesBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const root = await getDb();
  return root.transaction(async (tx) => storeCandidates(tx as unknown as Db, r.data.runId, r.data.candidates));
}

async function storeCandidates(db: Db, runId: string, candidates: z.output<typeof candidateSchema>[]) {
  const { takenTitles } = await import("./topic-flows");
  const { isNearDuplicateTitle } = await import("../seo-intel/editorial");
  const taken = await takenTitles(db);
  const intentCache = new Map<string, IntentSignature>();
  let created = 0;
  let updated = 0;
  let repeated = 0;
  const dropped: Dropped = { published: 0, covered: 0, known: 0 };
  const createdIds: string[] = [];
  /** Topics dropped before validation and kept as invalid (D-196). */
  const invalidIds: string[] = [];
  const drops: { title: string; reason: string }[] = [];
  const decided: DiscoveryDecisionInput[] = [];
  const decide = (c: z.output<typeof candidateSchema>, decision: DiscoveryDecision, rule: string, target: string | null = null, detail: Record<string, unknown> = {}) => {
    if (!c.candidateKey) return; // an older agent sends no key: nothing to record the decision under
    const kind = c.sources[0]?.kind ?? "";
    decided.push({ candidateKey: c.candidateKey, title: c.title, source: SOURCE_OF_KIND[kind] ?? kind, decision, rule, target, detail });
  };
  const recordItems = async (sources: Source[], candidateId: string | null) => {
    for (const s of sources) {
      const key = itemKey(s);
      if (!key) continue;
      await db.execute(sql`
        insert into seo_topic_source_items (source, item_key, candidate_id, url, title, published_at, first_run_id, last_run_id)
        values (${s.kind}, ${key}, ${candidateId}, ${s.url ?? null}, ${s.title ?? null}, ${atOf(s)}::timestamptz, ${runId}, ${runId})
        on conflict (source, item_key) do update set last_seen_at = now(), last_run_id = excluded.last_run_id,
          seen_count = seo_topic_source_items.seen_count + case when seo_topic_source_items.last_run_id = excluded.last_run_id then 0 else 1 end,
          candidate_id = coalesce(seo_topic_source_items.candidate_id, excluded.candidate_id)`);
    }
  };
  for (const c of candidates) {
    const fp = topicFingerprint(c.title);
    const keys = c.sources.map((s) => ({ source: s.kind, key: itemKey(s) })).filter((k) => k.key);
    const known = keys.length
      ? rowsOf<{ source: string; item_key: string; candidate_id: string | null }>(
          await db.execute(sql`select source, item_key, candidate_id from seo_topic_source_items where (source || ':' || item_key) = any(${textArray(keys.map((k) => `${k.source}:${k.key}`))}::text[])`),
        )
      : [];
    const knownTopic = known.find((k) => k.candidate_id)?.candidate_id ?? null;
    const [existing] = rowsOf<{ id: string; sources: unknown; signals: Record<string, unknown> | null; status: string; keywords: string[] | string | null; last_run_id: string | null }>(
      c.mergeInto
        ? await db.execute(sql`select id, sources, signals, status, keywords, last_run_id from seo_topic_candidates where id = ${c.mergeInto}`)
        : await db.execute(sql`select id, sources, signals, status, keywords, last_run_id from seo_topic_candidates where fingerprint = ${fp} ${knownTopic ? sql`or id = ${knownTopic}` : sql``} order by (fingerprint = ${fp}) desc limit 1`),
    );
    if (existing) {
      await recordItems(c.sources, existing.id);
      if (existing.last_run_id === runId) {
        repeated++; // this run already updated it (a retried request, or two stories merged into one topic)
        decide(c, "seen_before", "repeated_in_run", existing.id);
        continue;
      }
      const old = (Array.isArray(existing.sources) ? existing.sources : []) as Source[];
      const joined = [...old, ...c.sources.filter((s) => !old.some((o) => sourceKey(o) === sourceKey(s)))].slice(-40);
      const prev = (existing.signals ?? {}) as Record<string, unknown> & { history?: unknown[] };
      const { history: prevHistory, ...prevNow } = prev;
      const history = [...(Array.isArray(prevHistory) ? prevHistory : []), { runId: prev.runId ?? null, ...prevNow }].slice(-10);
      const signals = { ...c.signals, runId, history };
      const oldKeywords = Array.isArray(existing.keywords) ? existing.keywords : typeof existing.keywords === "string" ? existing.keywords.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : [];
      const keywords = [...new Set([...oldKeywords, ...c.keywords])].slice(0, 30);
      await db.execute(sql`
        update seo_topic_candidates set sources = ${JSON.stringify(joined)}::jsonb, signals = ${JSON.stringify(signals)}::jsonb,
          summary = case when summary = '' and ${c.summary} <> '' then ${c.summary} else summary end,
          keywords = ${textArray(keywords)}::text[],
          time_sensitive = time_sensitive or ${c.timeSensitive}, site_match = coalesce(${c.siteMatch ? JSON.stringify(c.siteMatch) : null}::jsonb, site_match),
          category = coalesce(category, ${c.category ?? null}), seen_count = seen_count + 1, last_seen_at = now(), last_run_id = ${runId}, updated_at = now()
        where id = ${existing.id}`);
      updated++;
      if (c.mergeInto) decide(c, "merged_into", "same_story_as_open_topic", existing.id);
      else decide(c, "seen_before", "found_in_earlier_run", existing.id, { by: knownTopic === existing.id ? "source_item" : "fingerprint" });
      continue;
    }
    // Every item already seen and dropped before: nothing new.
    if (keys.length && known.length === keys.length) {
      dropped.known++;
      await recordItems(c.sources, null);
      decide(c, "seen_before", "items_seen_before", null, { items: keys.length });
      continue;
    }
    // A new version of something already published is a new topic (Phase 04), not a repeat.
    const dup = isNearDuplicateTitle(c.title, taken, undefined, { distinctVersions: true });
    const covered = c.signals.site_covered === true && !c.timeSensitive;
    // KAN-160 (D-385): a title that asks a search engine the same as one on the calendar or published (same intent about
    // the same thing, in other words: "Karpenter on EKS" and "EKS autoscaling") is not a new topic either.
    const same = dup || covered ? null : bestOverlap([c.title], taken.map((title, i) => ({ kind: "calendar" as const, id: String(i), title })), intentCache);
    if (dup || covered || same) {
      if (dup || same) dropped.published++;
      else dropped.covered++;
      const reason = dup
        ? `repeats “${dup}” (on the calendar or published)`
        : same
          ? `asks the same as “${same.target.title}” (on the calendar or published): ${same.comparison.reason.charAt(0).toLowerCase()}${same.comparison.reason.slice(1, -1)}`
          : `the site already covers it (${c.siteMatch?.path ?? "an article"})`;
      drops.push({ title: c.title, reason });
      // D-196: kept under Topics → Invalid for tracking (rejected, invalid, with the reason), not validated by a model.
      // A person can edit it there and validate it again, or mark it valid. Seen again, it is this topic again.
      const explanation = `Not sent to validation: ${reason}.`;
      const validation = { outcome: "invalid", reason: explanation, reasons: [explanation], checks: [{ key: dup ? "duplicate" : same ? "intent_overlap" : "site_covered", result: "fail", detail: reason }], runId, by: "discovery" };
      const kept = rowsOf<{ id: string }>(
        await db.execute(sql`
          insert into seo_topic_candidates (fingerprint, title, summary, keywords, category, time_sensitive, sources, signals, site_match, first_run_id, last_run_id, status, validation_status,
            validation_explanation, validation, validated_at, decided_at)
          values (${fp}, ${c.title}, ${c.summary}, ${textArray(c.keywords)}::text[], ${c.category ?? null}, ${c.timeSensitive},
            ${JSON.stringify(c.sources)}::jsonb, ${JSON.stringify({ ...c.signals, runId })}::jsonb, ${c.siteMatch ? JSON.stringify(c.siteMatch) : null}::jsonb, ${runId}, ${runId}, 'rejected', 'invalid',
            ${explanation}, ${JSON.stringify(validation)}::jsonb, now(), now())
          on conflict (fingerprint) do nothing returning id`),
      );
      if (kept.length) invalidIds.push(kept[0]!.id);
      if (dup) decide(c, "already_covered", "published_or_scheduled", dup);
      else if (same) decide(c, "already_covered", "same_search_intent", same.target.title, { score: same.comparison.score, intent: (intentCache.get(c.title) ?? intentSignature(c.title)).intent, version: INTENT_VERSION });
      else decide(c, "already_covered", "site_covers", c.siteMatch?.path ?? null, c.siteMatch ? { score: c.siteMatch.score } : {});
      await recordItems(c.sources, kept[0]?.id ?? null);
      continue;
    }
    const inserted = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into seo_topic_candidates (fingerprint, title, summary, keywords, category, time_sensitive, sources, signals, site_match, first_run_id, last_run_id, status, validation_status)
        values (${fp}, ${c.title}, ${c.summary}, ${textArray(c.keywords)}::text[], ${c.category ?? null}, ${c.timeSensitive},
          ${JSON.stringify(c.sources)}::jsonb, ${JSON.stringify({ ...c.signals, runId })}::jsonb, ${c.siteMatch ? JSON.stringify(c.siteMatch) : null}::jsonb, ${runId}, ${runId}, 'new', 'new')
        on conflict (fingerprint) do nothing returning id`),
    );
    if (inserted.length) {
      created++;
      createdIds.push(inserted[0]!.id);
      taken.push(c.title);
      await recordItems(c.sources, inserted[0]!.id);
      decide(c, "created", "new_topic", inserted[0]!.id);
    } else {
      repeated++;
      decide(c, "seen_before", "same_fingerprint");
    }
  }
  await recordDecisions(db, runId, decided);
  // The first decision recorded for each candidate stands: a replayed request returns what the first one decided.
  const stored = await decisionsFor(db, runId, decided.map((d) => d.candidateKey));
  const decisions = decided.map((d) => ({ ...d, ...(stored.get(d.candidateKey) ?? {}) }));
  return { created, updated, repeated, dropped, drops: drops.slice(0, 20), createdIds, invalidIds, decisions };
}

const sourceOutcome = z.object({
  status: z.enum(["succeeded", "empty", "failed", "skipped"]),
  found: z.number().int().min(0).default(0),
  error: z.string().max(500).nullable().optional(),
  note: z.string().max(600).nullable().optional(),
  /**
   * D-340: news only — when the run read the stories (before it asked for those since the last read, with a small
   * overlap). The next run reads from here, not from when this one finished, so a story ingested by a concurrent run
   * between the read and the finish is not skipped. Without it (an older agent), the finish time, as before.
   */
  readAt: z.iso.datetime({ offset: true }).optional(),
});
const finishBody = z.object({
  seedRefreshId: z.uuid().optional(),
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
  /**
   * D-178: what each source asked in this run did (sources not due are left out). succeeded / empty: due again after
   * its interval; failed: after a back-off that doubles with each failure in a row; skipped: switched off or not
   * configured, no back-off.
   */
  sources: z.partialRecord(z.enum(DISCOVERY_SOURCES), sourceOutcome).default({}),
  /** D-304: where this run's raw candidates went (seo-agent find_content_topics.py funnel_of); Editorial → Discovery. */
  funnel: discoveryFunnelSchema.optional(),
  /** Phase 04: the run's ledger (seo-agent ledger_of): sources on, due, asked, skipped; content sources; costs; failures. */
  // A ledger this version cannot read never fails the run's finish: it is left off the record.
  ledger: discoveryLedgerSchema.optional().catch(undefined),
  /**
   * KAN-169: the decisions the flow took itself (no usable title, no demand, a duplicate of another candidate); the
   * web app recorded the stored candidates' decisions as it stored them. With the funnel, the run's decisions must add
   * up to its raw candidates, or the run is an accounting error.
   */
  decisions: z.array(discoveryDecisionSchema).max(5000).optional(),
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

/**
 * Each asked source's state after this run (pure): next due time and failures in a row.
 * When `intervalMinutes` is null (scheduled runs skip it), `nextDueAt` is null on non-failure outcomes (and `sourceDue`
 * treats null intervals as not due on scheduled runs); failures still record back-off.
 */
export function nextSourceState(prev: { consecutive_failures: number } | undefined, o: z.output<typeof sourceOutcome>, intervalMinutes: number | null, now: Date) {
  const failures = o.status === "failed" ? Number(prev?.consecutive_failures ?? 0) + 1 : 0;
  const wait = o.status === "failed" ? Math.max(intervalMinutes ?? 0, backoffMinutes(failures)) : (intervalMinutes ?? 0);
  return { failures, nextDueAt: wait > 0 ? new Date(now.getTime() + wait * 60_000).toISOString() : null };
}

/**
 * POST /editorial/discovery/finish — each asked source's state (rate limits, back-off), one seo_sync_jobs row for a run
 * that asked any source (a run with nothing due leaves no row), the X row closed. Returns how many topics
 * are waiting for validation: the flow starts validate_calendar_topic_flow when there are any.
 */
export async function discoveryFinish(raw: unknown, now = new Date()) {
  const r = finishBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = r.data;
  const db = await getDb();
  const settings = await getDiscoverySettings();
  const states = await sourceStates(db);
  await db.transaction(async (tx) => {
    if (b.decisions?.length) await recordDecisions(tx as unknown as Db, b.runId, b.decisions);
    for (const [k, o] of Object.entries(b.sources) as [DiscoverySource, z.output<typeof sourceOutcome>][]) {
      const next = nextSourceState(states.get(k), o, settings.intervals[k], now);
      // Do not advance news.last_success_at on an empty run (e.g., no news_sources due): discoveryPlan uses it as `since`,
      // so advancing it when nothing was consumed could skip clusters created concurrently or with older published_at.
      const advanceSuccess = o.status === "succeeded" || (o.status === "empty" && k !== "news");
      const readAt = o.readAt && Date.parse(o.readAt) < now.getTime() ? new Date(o.readAt).toISOString() : now.toISOString();
      const successAt = advanceSuccess ? readAt : null;
      // A run that read earlier and finished later never moves the cursor back (greatest() ignores a null).
      await tx.execute(sql`
        insert into seo_discovery_sources (source, last_attempt_at, last_success_at, last_status, last_error, last_note, last_found, last_run_id, consecutive_failures, next_due_at, updated_at)
        values (${k}, ${now.toISOString()}::timestamptz, ${successAt}::timestamptz, ${o.status}, ${o.error ?? null}, ${o.note ?? null}, ${o.found}, ${b.runId}, ${next.failures}, ${next.nextDueAt}::timestamptz, now())
        on conflict (source) do update set last_attempt_at = excluded.last_attempt_at, last_success_at = greatest(excluded.last_success_at, seo_discovery_sources.last_success_at),
          last_status = excluded.last_status, last_error = excluded.last_error, last_note = excluded.last_note, last_found = excluded.last_found, last_run_id = excluded.last_run_id,
          consecutive_failures = excluded.consecutive_failures, next_due_at = excluded.next_due_at, updated_at = now()`);
    }
    if (b.seedRefreshId && b.sources.dataforseo && b.sources.dataforseo.status !== "skipped") {
      // An older in-flight run must leave a newly saved seed refresh pending.
      await tx.execute(sql`update ${schema.setting} set value = value - 'seedRefreshId'
        where key = ${DISCOVERY_SETTINGS_KEY} and value ->> 'seedRefreshId' = ${b.seedRefreshId}`);
    }
  });
  // KAN-169: a run that sent its decisions must have recorded exactly one per raw candidate (the flow checks too).
  let status = b.status;
  let error = b.error ?? null;
  if (b.decisions && b.funnel && b.status !== "skipped") {
    const { total } = await decisionCounts(b.runId, db);
    if (total !== b.funnel.raw) {
      status = "failed";
      error = `Accounting error: ${total} decisions recorded for ${b.funnel.raw} raw candidates.${error ? ` ${error}` : ""}`.slice(0, 500);
      log.error("discovery accounting error", { operation: "editorial_discovery", runId: b.runId, decisions: total, raw: b.funnel.raw });
    }
  }
  await recordRequests(db, X_DISCOVERY_JOB, b.runId, 0, status === "skipped" ? "skipped" : status).catch(() => {});
  const asked = Object.values(b.sources).some((o) => o && o.status !== "skipped");
  if (asked || status === "failed") {
    const origin = await runOrigin(db, b.runId).catch(() => ({ trigger: "manual" as const, actor: "seo-agent" }));
    await db.execute(sql`
      insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, api_requests, error, correlation_id, actor, detail)
      values ('editorial_discovery', ${origin.trigger}, ${status}, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz, ${b.created + b.updated}, 0, ${error}, ${b.runId}, ${origin.actor},
        ${JSON.stringify({ via: "find_content_topics_flow", topics: b.topics, created: b.created, updated: b.updated, counts: b.counts, sources: b.sources, ...(Object.keys(b.notes).length ? { notes: b.notes } : {}), ...(b.funnel ? { funnel: b.funnel } : {}), ...(b.ledger ? { ledger: b.ledger } : {}) })}::jsonb)`);
  }
  const { handedOnTitles, pendingValidation, scheduleWaiting } = await import("./topic-flows");
  const pending = await pendingValidation(db, now);
  // Phase 5: with nothing to validate, valid topics still waiting for a date start schedule_topic_flow after this run.
  const validWaiting = pending > 0 ? 0 : await scheduleWaiting(db, now);
  // D-322: the names of the topics this run hands on, on its sync record, for "Handed on" in Discovery's run details.
  if ((pending > 0 || validWaiting > 0) && (asked || status === "failed")) {
    const titles = await handedOnTitles(pending > 0 ? "validation" : "scheduling", db, now).catch(() => []);
    if (titles.length) {
      await db
        .execute(sql`update seo_sync_jobs set detail = coalesce(detail, '{}'::jsonb) || ${JSON.stringify({ handedOn: titles })}::jsonb
          where job_type = 'editorial_discovery' and correlation_id = ${b.runId}`)
        .catch(() => {});
    }
  }
  return { ok: true, usedThisMonth: await monthRequests(db, now), pendingValidation: pending, validWaiting, ...(status !== b.status ? { accountingError: error } : {}) };
}

const dfsBody = z.object({ runId: z.string().min(1).max(100) });

/**
 * POST /editorial/discovery/dataforseo — DataForSEO Labs keyword ideas (Live) for the owner's seed keywords (D-178),
 * within the monthly DataForSEO budget. Refused (409) while the source is off; 429 when the budget is used up.
 */
export async function discoveryDataForSeo(raw: unknown, deps: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; now?: Date } = {}) {
  const r = dfsBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError("Invalid request: runId is required.", 400, "invalid");
  const db = await getDb();
  const settings = await getDiscoverySettings();
  const { getSeoSettings } = await import("../seo-intel/settings");
  const seo = await getSeoSettings();
  const dfs = await import("../seo-intel/dataforseo");
  const creds = dfs.dfsCredentials(deps.env ?? (await xEnv()));
  if (!settings.dataforseo.seeds.length) throw new CallbackError("No seed keywords are set (Topic discovery → DataForSEO).", 409, "dataforseo_off");
  if (!seo.dataforseo.enabled) throw new CallbackError("DataForSEO is switched off (Settings → Integrations → DataForSEO).", 409, "dataforseo_off");
  if (!creds) throw new CallbackError("DataForSEO credentials are not configured (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD).", 409, "dataforseo_not_configured");
  try {
    const out = await dfs.discoveryKeywordIdeas(db, seo.dataforseo, settings.dataforseo.seeds, { maxIdeas: settings.dataforseo.maxIdeas, runId: r.data.runId, creds, now: deps.now, fetchImpl: deps.fetchImpl });
    return { ideas: out.ideas.map((i) => ({ keyword: i.keyword, searchVolume: i.searchVolume, keywordDifficulty: i.keywordDifficulty, cpc: i.cpc, competition: i.competition, mainIntent: i.mainIntent })), costUsd: out.costUsd, seeds: settings.dataforseo.seeds.length };
  } catch (e) {
    if (e instanceof dfs.DataForSeoError) throw new CallbackError(e.message, e.code === "budget" ? 429 : e.code === "auth" || e.code === "quota" ? 422 : 502, `dataforseo_${e.code}`);
    throw e;
  }
}

export type TopicCandidate = {
  id: string;
  title: string;
  summary: string;
  status: string;
  /** Search queries the topic is about; the first is its target keyword once a person set one (KAN-63). */
  keywords: string[];
  category: string | null;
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
    /** D-178: where a routed topic's suggestion is. */
    routedTo?: "technical" | "content_audit";
    target?: { path?: string; articleId?: string | null } | null;
    override?: { by: string; at: string; reason: string };
    /** D-162: what the Topic validation crew found. */
    research?: { outcome?: string; reason?: string; facts?: string[]; caveats?: string[]; runId?: string };
    /** KAN-160 (D-385): the article, open topic or calendar entry it asks the same as, and why (lib/editorial/intent.ts). */
    intentOverlap?: { outcome: "update_existing" | "merge" | "kept"; score: number; target: { kind: "article" | "topic" | "calendar"; id: string; title: string; path: string | null }; reason: string };
  } | null;
  recommendationId: string | null;
  /** D-178: the validator's verdict and its improved words (the original title and summary above are never changed). */
  validationStatus: "new" | "valid" | "invalid" | "held" | "failed";
  improvedTitle: string | null;
  improvedDescription: string | null;
  angle: string | null;
  audience: string | null;
  validationScore: number | null;
  validationExplanation: string | null;
  validationError: string | null;
  validationEvidence: { url: string; title?: string; note?: string }[];
  scheduledFor: string | null;
};

/** The newest candidates (for the calendar's discovery views and tests), optionally by status and validation status. */
export async function listCandidates(opts: { status?: string; validationStatus?: string; limit?: number } = {}, db?: Db): Promise<TopicCandidate[]> {
  db ??= await getDb();
  const where = [opts.status ? sql`status = ${opts.status}` : null, opts.validationStatus ? sql`validation_status = ${opts.validationStatus}` : null].filter((x) => x !== null);
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select * from seo_topic_candidates ${where.length ? sql`where ${sql.join(where, sql` and `)}` : sql``} order by last_seen_at desc limit ${opts.limit ?? 200}`),
  );
  return rows.map(candidateOf);
}

/** One seo_topic_candidates row as a TopicCandidate (also used by Topics, lib/editorial/topic-lifecycle.ts). */
export function candidateOf(r: Record<string, unknown>): TopicCandidate {
  return {
    id: String(r.id),
    title: String(r.title),
    summary: String(r.summary ?? ""),
    status: String(r.status),
    keywords: Array.isArray(r.keywords) ? (r.keywords as string[]) : typeof r.keywords === "string" ? r.keywords.replace(/^\{|\}$/g, "").split(",").map((k) => k.replace(/^"|"$/g, "")).filter(Boolean) : [],
    category: (r.category as string | null) ?? null,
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
    validationStatus: (String(r.validation_status ?? "new") as TopicCandidate["validationStatus"]),
    improvedTitle: (r.improved_title as string | null) ?? null,
    improvedDescription: (r.improved_description as string | null) ?? null,
    angle: (r.angle as string | null) ?? null,
    audience: (r.audience as string | null) ?? null,
    validationScore: r.validation_score === null || r.validation_score === undefined ? null : Number(r.validation_score),
    validationExplanation: (r.validation_explanation as string | null) ?? null,
    validationError: (r.validation_error as string | null) ?? null,
    validationEvidence: (Array.isArray(r.validation_evidence) ? r.validation_evidence : []) as TopicCandidate["validationEvidence"],
    scheduledFor: r.scheduled_for ? new Date(String(r.scheduled_for)).toISOString() : null,
  };
}
