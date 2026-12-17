import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import { recordContentDecision, recordEditorialIntentOverlap, recordEditorialTopicValidation, recordSeoRecommendations } from "../metrics";
import { CallbackError } from "../seo-agent/callbacks";
import { isNearDuplicateTitle, themeOf } from "../seo-intel/editorial";
import { siteOrigin } from "../seo-intel/urls";
import { calendarOriginOf } from "./calendar-leftovers";
import { bestOverlap, storedOverlap, type IntentSignature, type OverlapMatch, type OverlapTarget, type StoredIntentOverlap } from "./intent";
import { factorsOf, isEmerging, MIN_SOURCE_AVAILABILITY, OPPORTUNITY_VERSION, opportunityFactors, scoreOpportunity, topicOutcome, validationChecks, type JudgedScores, type OpportunityInput } from "./opportunity";
import { ALL_VALID_TOPICS, opportunityWeightsOf, TOPIC_FACTORS, TOPIC_WEIGHTS, type RankingSettings } from "./ranking-policy";
import type { EditorialSettings } from "./policy";
import { averageArticleCostUsd, capacityNow } from "./capacity";
import { CAPACITY_SLOT_COUNT_MAX, CAPACITY_SLOT_WINDOW_DAYS, capacityWaiting, type Capacity } from "./capacity-policy";
import { fitTitle, personsTopic, TITLE_MAX, titleTooLong } from "./titles";
import { judge, loadArticleUrls, loadSearchConsole, pageHits, queryKey, recommendationFor, researchRecommendation, storedVerdict, topicQueries, type ArticleRef, type QueryRow, type SearchConsoleIndex, type Verdict } from "./validation";
import { keywordMetricsSql } from "../seo-intel/keyword-metrics-sql";
import { TOP_POSITIONS } from "../seo-intel/rules";
import { decideTopic } from "./decision";
import { topicDecisionColumns } from "./decision-store";

/**
 * The web side of the editorial topic flows (D-178). Topics live in seo_topic_candidates; the flows in the SEO agent
 * decide, this module stores, and every hand-over between runs is an atomic claim so two runs never take one topic.
 *
 *   POST /editorial/topics/validation/claim     validate_calendar_topic_flow takes up to `limit` topics: new ones, and
 *                                               the recoverable ones (failed or held, retried with a back-off; a claim
 *                                               whose run died is taken over after its lease)
 *   POST /editorial/topics/validation/result    each topic's verdict (valid, invalid, held, failed), improved title,
 *                                               description, angle, audience, keywords, score, explanation, evidence
 *                                               and model metadata; the original title and summary are never changed
 *   POST /editorial/topics/schedule/candidates  schedule_topic_flow reads the valid unscheduled topics, with what its
 *                                               deterministic ranking needs
 *   POST /editorial/topics/schedule/commit      stores every topic's ranking, claims at most five, gives each a
 *                                               publication slot under the publishing settings and a calendar entry
 *
 * Nothing here writes an article or publishes: a calendar entry is where the editorial pipeline takes over (D-148).
 */

/** A validation claim older than this belongs to a run that died: the next run takes the topic over. */
export const VALIDATION_LEASE_MINUTES = 30;
/** A schedule claim older than this is released the same way. */
export const SCHEDULE_LEASE_MINUTES = 15;
/** A topic is validated at most this many times (claims count, so one that crashes every run stops being retried). */
export const MAX_VALIDATION_ATTEMPTS = 3;
/** A failed validation is retried after 15 minutes, then 30, 60 … (doubling with each attempt). */
export const FAILED_RETRY_MINUTES = 15;
/** A held topic (not enough to decide) is looked at again after a day. */
export const HELD_RETRY_HOURS = 24;
/**
 * The spec's cap: at most five topics are scheduled per run, and claimed per commit request. The owner's "at most per
 * run" can only lower it, or choose "all valid topics" (D-189): then the flow commits them five at a time.
 */
export const MAX_SCHEDULED_PER_RUN = 5;
const SCHEDULE_LOCK = 7_250_175; // advisory lock: one slot assignment at a time, whoever schedules

export const VALIDATION_STATUSES = ["new", "valid", "invalid", "held", "failed"] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
const uuidArray = (xs: string[]) => `{${xs.join(",")}}`;
const asList = (v: string[] | string | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")).filter(Boolean) : []);
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
const invalid = (e: z.ZodError) => new CallbackError(`Invalid request: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");

/** Titles a new calendar entry must not repeat: open calendar entries and articles published or scheduled in the last year. */
export async function takenTitles(db: Db): Promise<string[]> {
  const rows = rowsOf<{ title: string }>(
    await db.execute(sql`
      select title from seo_editorial_calendar where status not in ('dropped')
      union all select title from post where deleted_at is null and status in ('published', 'scheduled') and coalesce(published_at, saved_at) > now() - interval '365 days'`),
  );
  return rows.map((r) => r.title);
}

/** The category a topic belongs to: its own, a news topic's category, else the editorial theme's. */
export function categoryOf(c: { category: string | null; title: string; keywords: string[]; signals: Record<string, unknown> }, topicCategories: Map<string, string>): string | null {
  if (c.category) return c.category;
  for (const slug of Array.isArray(c.signals.news_topic_slugs) ? (c.signals.news_topic_slugs as string[]) : []) {
    const cat = topicCategories.get(slug);
    if (cat) return cat;
  }
  return themeOf(`${c.title} ${c.keywords.join(" ")}`)?.category ?? null;
}

async function newsTopicCategories(db: Db): Promise<Map<string, string>> {
  return new Map(rowsOf<{ slug: string; category_slug: string | null }>(await db.execute(sql`select slug, category_slug from news_topics where category_slug is not null`)).map((r) => [r.slug, r.category_slug!]));
}

type KeywordMetricRow = { query: string; searchVolume: number | null; keywordDifficulty: number | null; mainIntent: string | null };

async function keywordMetrics(db: Db, queries: string[]): Promise<Map<string, KeywordMetricRow>> {
  const qs = [...new Set(queries.map((q) => q.toLowerCase()).filter((q) => q.length > 1 && q.length <= 80))];
  if (!qs.length) return new Map();
  const rows = rowsOf<{ query: string; search_volume: number | null; keyword_difficulty: number | null; main_intent: string | null }>(
    await db.execute(sql`select query, search_volume, keyword_difficulty, main_intent from ${keywordMetricsSql()} km where query = any(${textArray(qs)}::text[])`),
  );
  return new Map(rows.map((m) => [m.query.toLowerCase(), { query: m.query, searchVolume: m.search_volume, keywordDifficulty: m.keyword_difficulty, mainIntent: m.main_intent }]));
}

const queriesOf = (title: string, keywords: string[]) => [title.replace(/#/g, " ").replace(/\s+/g, " ").trim().toLowerCase(), ...keywords.map((k) => k.toLowerCase())];

type TopicRow = {
  id: string;
  title: string;
  summary: string;
  keywords: string[] | string | null;
  improved_keywords: string[] | string | null;
  category: string | null;
  time_sensitive: boolean;
  sources: unknown;
  signals: Record<string, unknown> | null;
  site_match: { path?: string; title?: string; score?: number } | null;
  status: string;
  validation_status: ValidationStatus;
  validation_attempts: number;
  validation: Record<string, unknown> | null;
  validation_score: number | null;
  improved_title: string | null;
  improved_description: string | null;
  angle: string | null;
  audience: string | null;
  validation_explanation: string | null;
  validation_evidence: { url: string; title?: string; note?: string }[] | null;
  first_seen_at: string;
  last_seen_at: string;
};

const withoutHistory = (s: Record<string, unknown> | null) => Object.fromEntries(Object.entries(s ?? {}).filter(([k]) => k !== "history" && k !== "runId"));
const sourcesOf = (v: unknown) => (Array.isArray(v) ? (v as { kind?: string; url?: string; title?: string; publisher?: string; at?: string; ref?: string }[]) : []);

// --- Validation -----------------------------------------------------------------------------------------------------

/**
 * SQL: topics validate_calendar_topic_flow may take now. Unprocessed topics are recovered here: a new one (also one
 * whose earlier claim's run died: the claim is older than the lease), a failed one after its back-off, a held one
 * after a day, each at most MAX_VALIDATION_ATTEMPTS times.
 */
function claimable(now: Date) {
  const lease = new Date(now.getTime() - VALIDATION_LEASE_MINUTES * 60_000).toISOString();
  const held = new Date(now.getTime() - HELD_RETRY_HOURS * 3_600_000).toISOString();
  return sql`t.status = 'new' and (t.validation_claimed_by is null or t.validation_claimed_at < ${lease}::timestamptz) and t.validation_attempts < ${MAX_VALIDATION_ATTEMPTS} and (
    t.validation_status = 'new'
    or (t.validation_status = 'failed' and coalesce(t.validated_at, t.updated_at) < ${now.toISOString()}::timestamptz - make_interval(mins => (${FAILED_RETRY_MINUTES} * power(2, greatest(t.validation_attempts - 1, 0)))::int))
    or (t.validation_status = 'held' and coalesce(t.validated_at, t.updated_at) < ${held}::timestamptz))`;
}

/**
 * New topics that ran out of attempts without a verdict (every claim's run died) are failed, with why, so they show in
 * the Failed list instead of waiting for ever.
 */
async function failExhausted(db: Db, now: Date): Promise<number> {
  const lease = new Date(now.getTime() - VALIDATION_LEASE_MINUTES * 60_000).toISOString();
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_topic_candidates set validation_status = 'failed', validation_claimed_by = null, validation_claimed_at = null, validated_at = ${now.toISOString()}::timestamptz,
        validation_error = ${`Validation did not finish in ${MAX_VALIDATION_ATTEMPTS} attempts (each run stopped before it stored a verdict).`}, updated_at = now()
      where status = 'new' and validation_status = 'new' and validation_attempts >= ${MAX_VALIDATION_ATTEMPTS}
        and (validation_claimed_by is null or validation_claimed_at < ${lease}::timestamptz)
      returning id`),
  );
  return rows.length;
}

/**
 * How many topics validate_calendar_topic_flow could take now; its event trigger after find_content_topics_flow starts
 * it when > 0. 0 while a validation run holds live claims: that run (or the discovery run after it ends) takes the
 * rest, so validation runs never pile up behind each other on a frequent discovery.
 */
export async function pendingValidation(db?: Db, now = new Date()): Promise<number> {
  db ??= await getDb();
  const lease = new Date(now.getTime() - VALIDATION_LEASE_MINUTES * 60_000).toISOString();
  const [r] = rowsOf<{ n: number; busy: boolean }>(
    await db.execute(sql`
      select (select count(*)::int from seo_topic_candidates t where ${claimable(now)}) as n,
        exists (select 1 from seo_topic_candidates where status = 'new' and validation_claimed_by is not null and validation_claimed_at >= ${lease}::timestamptz) as busy`),
  );
  return r?.busy ? 0 : Number(r?.n ?? 0);
}

/**
 * The names of the topics a discovery run hands on (D-322, the owner: "it should list the topic names also"): the
 * topics validation could take now (`to: "validation"`) or the valid topics waiting for a date (`to: "scheduling"`),
 * newest first, at most `limit`. Recorded on the run's sync record and listed under "Handed on" in its details.
 */
export async function handedOnTitles(to: "validation" | "scheduling", db?: Db, now = new Date(), limit = 20): Promise<string[]> {
  db ??= await getDb();
  const where = to === "validation" ? claimable(now) : schedulable(now);
  // The title the Calendar shows: a person's as written, otherwise the improved one (workspace.ts topicTitle).
  const persons = sql.raw(`(jsonb_typeof(t.signals -> 'manual') = 'object' or jsonb_typeof(t.signals -> 'edited') in ('object', 'array'))`);
  const rows = rowsOf<{ title: string }>(
    await db.execute(sql`select (case when ${persons} then t.title else coalesce(nullif(t.improved_title, ''), t.title) end) as title from seo_topic_candidates t where ${where} order by t.last_seen_at desc, t.title limit ${limit}`),
  );
  return rows.map((r) => r.title);
}

const claimBody = z.object({
  runId: z.string().min(1).max(100),
  /** Topics a person asked to validate (Topics → Validate); empty: the queue. */
  candidateIds: z.array(z.string().uuid()).max(20).default([]),
  limit: z.number().int().min(1).max(20),
});

/**
 * POST /editorial/topics/validation/claim — atomically take topics for one validation run (FOR UPDATE SKIP LOCKED: a
 * concurrent run gets other topics, never the same ones). Each claimed topic comes with its evidence: sources, signals,
 * keyword metrics, and what Search Console shows about the site's own pages for its queries (the existing-content
 * check). `existingTitles`: calendar entries and recent articles, for the overlap check.
 */
export async function validationClaimCallback(raw: unknown, now = new Date()) {
  const r = claimBody.safeParse(raw ?? {});
  if (!r.success) throw invalid(r.error);
  const { runId, candidateIds, limit } = r.data;
  const db = await getDb();
  const exhausted = candidateIds.length ? 0 : await failExhausted(db, now);
  const lease = new Date(now.getTime() - VALIDATION_LEASE_MINUTES * 60_000).toISOString();
  // A person's Validate takes the topic whatever its verdict (a new check), as long as no live run holds it.
  const pick = candidateIds.length
    ? sql`t.id = any(${uuidArray(candidateIds)}::uuid[]) and t.status = 'new' and (t.validation_claimed_by is null or t.validation_claimed_at < ${lease}::timestamptz)`
    : claimable(now);
  const rows = rowsOf<TopicRow>(
    await db.execute(sql`
      update seo_topic_candidates t set validation_claimed_by = ${runId}, validation_claimed_at = ${now.toISOString()}::timestamptz, validation_attempts = t.validation_attempts + 1, updated_at = now()
      from (select t.id from seo_topic_candidates t where ${pick} order by (t.validation_status = 'new') desc, t.last_seen_at desc limit ${limit} for update skip locked) p
      where t.id = p.id
      returning t.*`),
  );
  if (!rows.length) return { topics: [], exhausted, existingTitles: [], categories: [], searchConsole: { enabled: false, window: null } };
  const [{ getValidationSettings }, sc, articles, titles, cats] = await Promise.all([import("./validation"), loadSearchConsole(db), loadArticleUrls(db), takenTitles(db), newsTopicCategories(db)]);
  const settings = await getValidationSettings(db);
  const metrics = await keywordMetrics(db, rows.flatMap((t) => queriesOf(t.title, asList(t.keywords))));
  const topics = rows.map((t) => {
    const keywords = asList(t.keywords);
    const signals = withoutHistory(t.signals);
    const km = queriesOf(t.title, keywords).map((q) => metrics.get(q)).filter((m): m is KeywordMetricRow => Boolean(m));
    const volumes = km.map((m) => m.searchVolume).filter((v): v is number => typeof v === "number");
    const queries = topicQueries({ title: t.title, keywords, signals });
    const keys = [...new Set(queries.map(queryKey).filter(Boolean))];
    const verdict = judge({ timeSensitive: t.time_sensitive, queries, rows: t.time_sensitive ? [] : keys.flatMap((k) => sc.byKey.get(k) ?? []), articles, searchVolume: volumes.length ? Math.max(...volumes) : null, window: sc.window }, { ...settings, enabled: true });
    const sources = sourcesOf(t.sources).slice(0, 12);
    return {
      id: t.id,
      title: t.title,
      summary: t.summary,
      keywords,
      category: categoryOf({ category: t.category, title: t.title, keywords, signals }, cats),
      timeSensitive: t.time_sensitive,
      sources,
      sourceUrl: sources.find((s) => s.url && /^https?:\/\//.test(s.url))?.url ?? null,
      signals,
      siteMatch: t.site_match,
      firstSeenAt: iso(t.first_seen_at),
      lastSeenAt: iso(t.last_seen_at),
      validationStatus: t.validation_status,
      attempts: Number(t.validation_attempts),
      keywordMetrics: km.slice(0, 8),
      // The existing-content check (D-161's rules): the site's own pages for the topic's queries.
      searchConsole: { outcome: verdict.outcome, reason: verdict.reason, target: verdict.target ? { path: verdict.target.path, query: verdict.target.query, position: verdict.target.position, impressions: verdict.target.impressions } : null, competing: verdict.competing.slice(0, 4).map((c) => ({ path: c.path, position: c.position, impressions: c.impressions })) },
    };
  });
  log.info("topics claimed for validation", { operation: "editorial_validation", outcome: `${topics.length} claimed`, runId });
  return {
    topics,
    exhausted,
    existingTitles: titles.slice(0, 300),
    categories: rowsOf<{ slug: string }>(await db.execute(sql`select slug from category order by sort`)).map((c) => c.slug),
    // The owner's switch: with it on, a valid verdict the Search Console check disagrees with is routed instead.
    searchConsole: { enabled: settings.enabled, window: sc.window },
  };
}

const score01 = z.number().min(0).max(1).nullable();
const resultItem = z.object({
  candidateId: z.string().uuid(),
  outcome: z.enum(["valid", "invalid", "held", "failed"]),
  improvedTitle: z.string().trim().max(200).default(""),
  improvedDescription: z.string().trim().max(2000).default(""),
  angle: z.string().trim().max(1000).default(""),
  audience: z.string().trim().max(500).default(""),
  format: z.string().trim().max(60).default(""),
  targetKeyword: z.string().trim().max(120).default(""),
  keywords: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  score: score01.default(null),
  confidence: score01.default(null),
  scores: z.partialRecord(z.enum(["relevance", "freshness", "search_intent", "seo_opportunity", "originality", "plausibility", "audience_relevance", "trending_potential"]), score01).default({}),
  explanation: z.string().trim().max(2000).default(""),
  reasons: z.array(z.string().trim().min(1).max(600)).max(10).default([]),
  evidence: z.array(z.object({ url: z.string().url().max(2000), title: z.string().max(300).default(""), note: z.string().max(600).default("") })).max(20).default([]),
  /** An existing article that already covers the topic ("/blog/slug"). */
  overlapPath: z.string().trim().max(300).default(""),
  /** D-343: the strategist's category for the topic (a category slug, kept only when it is one) and the search intent. */
  suggestedCategory: z.string().trim().max(60).default(""),
  searchIntent: z.string().trim().max(40).default(""),
  /**
   * D-343: the strategist's further judgements (0–1). Apart from `scores`, so an older web app (whose `scores` takes
   * only its eight keys) ignores them instead of refusing the whole result.
   */
  assessment: z
    .object({ technical_relevance: score01.optional(), practical_value: score01.optional(), source_availability: score01.optional(), evidence_potential: score01.optional() })
    .default({}),
  checks: z.array(z.object({ key: z.string().trim().min(1).max(40), result: z.enum(["pass", "fail", "warning", "skipped"]), detail: z.string().trim().max(600) })).max(12).default([]),
  /**
   * KAN-160 (D-385): the site's articles moks-rag found close to the topic, with their similarity (0–1): the evidence the
   * intent-overlap check weighs beside the titles. Optional, so an older seo-agent's result is still taken.
   */
  overlaps: z.array(z.object({ path: z.string().trim().min(1).max(300), similarity: z.number().min(0).max(1).nullable().default(null) })).max(20).default([]),
  /** Who decided: crew, agent, model alias and model, execution id, duration, tokens, cost, skill versions. */
  model: z.record(z.string().max(60), z.unknown()).default({}),
  error: z.string().trim().max(600).nullable().default(null),
});
const resultBody = z.object({ runId: z.string().min(1).max(100), results: z.array(resultItem).min(1).max(20) });
export type ValidationResult = z.output<typeof resultItem>;

type Measured = { queries: string[]; rows: QueryRow[]; searchVolume: number | null; keywordDifficulty: number | null; searchConsole: OpportunityInput["searchConsole"] };

/** A topic's measurements (D-343): the largest search volume of its queries with that keyword's difficulty, and its Search Console pages. */
async function measure(db: Db, t: TopicRow, keywords: string[], sc: SearchConsoleIndex, articles: Map<string, ArticleRef>): Promise<Measured> {
  const queries = topicQueries({ title: t.title, keywords, signals: withoutHistory(t.signals) });
  const keys = [...new Set(queries.map(queryKey).filter(Boolean))];
  const rows = keys.flatMap((k) => sc.byKey.get(k) ?? []);
  const metrics = [...(await keywordMetrics(db, queriesOf(t.title, keywords))).values()];
  const withVolume = metrics.filter((m) => typeof m.searchVolume === "number").sort((a, b) => b.searchVolume! - a.searchVolume! || a.query.localeCompare(b.query));
  const top = withVolume[0] ?? null;
  const kd = top?.keywordDifficulty ?? metrics.find((m) => typeof m.keywordDifficulty === "number")?.keywordDifficulty ?? null;
  const hits = pageHits(rows, articles);
  const positions = hits.map((h) => h.position).filter((p): p is number => p !== null);
  return {
    queries,
    rows,
    searchVolume: top?.searchVolume ?? null,
    keywordDifficulty: typeof kd === "number" ? kd : null,
    searchConsole: {
      synced: sc.window !== null,
      impressions: hits.reduce((n, h) => n + h.impressions, 0),
      bestPosition: positions.length ? Math.min(...positions) : null,
      ranking: hits.filter((h) => h.articleId && h.position !== null && h.position <= TOP_POSITIONS).length,
    },
  };
}

type OpenTopic = { id: string; title: string; original: string; firstSeenAt: string; status: string; validationStatus: string };

/**
 * Open topics that passed validation (scheduled, or new and valid or held): what a newer topic may repeat. One not yet
 * judged is not one: if it were rejected later, the topic merged into it would be lost.
 */
async function openTopics(db: Db): Promise<OpenTopic[]> {
  return rowsOf<{ id: string; title: string; improved_title: string | null; first_seen_at: string; status: string; validation_status: string }>(
    await db.execute(sql`select id, title, improved_title, first_seen_at, status, validation_status from seo_topic_candidates
      where status = 'scheduled' or (status = 'new' and validation_status in ('valid', 'held')) order by first_seen_at, id limit 2000`),
  ).map((r) => ({ id: String(r.id), title: r.improved_title || r.title, original: r.title, firstSeenAt: iso(r.first_seen_at) ?? "", status: r.status, validationStatus: r.validation_status }));
}

/** The older open topic this one repeats (near-duplicate title, original or improved), or null. Deterministic: the oldest first. */
export function duplicateIn(open: OpenTopic[], t: { id: string; title: string; first_seen_at: string }, improvedTitle: string): OpenTopic | null {
  const mine = new Date(t.first_seen_at).getTime();
  const titles = [t.title, improvedTitle].filter(Boolean);
  for (const o of open) {
    if (o.id === t.id) continue;
    const theirs = new Date(o.firstSeenAt).getTime();
    // Only an older topic (or, seen at the same moment, the one with the smaller id) is kept.
    if (!(theirs < mine || (theirs === mine && o.id < t.id))) continue;
    if (titles.some((x) => isNearDuplicateTitle(x, [o.title, o.original]))) return o;
  }
  return null;
}

/** Calendar entries no topic stands behind (added by hand, imported, from Git), not dropped, published or trashed: what a topic may repeat too. */
async function calendarEntries(db: Db): Promise<{ id: string; title: string }[]> {
  return rowsOf<{ id: string; title: string }>(
    await db.execute(sql`select c.id, c.title from seo_editorial_calendar c
      where c.status not in ('dropped', 'published') and c.trashed_at is null
        and not exists (select 1 from seo_topic_candidates x where x.calendar_id = c.id)
      order by c.created_at, c.id limit 2000`),
  ).map((r) => ({ id: String(r.id), title: String(r.title ?? "") }));
}

/**
 * KAN-160 (D-385): what a topic is compared with for search-intent overlap: the published articles (with the moks-rag
 * similarity the validation run found and how many of the topic's Search Console queries each already gets impressions
 * for), the older open topics (the order duplicateIn keeps) and the calendar entries no topic stands behind.
 */
export function intentTargets(
  t: { id: string; first_seen_at: string },
  input: { articles: Map<string, ArticleRef>; rows: QueryRow[]; rag: { path: string; similarity: number | null }[]; open: OpenTopic[]; calendar: { id: string; title: string }[] },
): OverlapTarget[] {
  const rag = new Map(input.rag.map((o) => [o.path.replace(/\/+$/, ""), o.similarity]));
  const queries = new Map<string, Set<string>>();
  for (const r of input.rows) if (r.impressions > 0) (queries.get(r.page) ?? queries.set(r.page, new Set()).get(r.page)!).add(queryKey(r.query));
  const mine = new Date(t.first_seen_at).getTime();
  return [
    ...[...input.articles].map(([url, a]): OverlapTarget => ({ kind: "article", id: a.id, title: a.title, path: a.path, support: { rag: rag.get(a.path) ?? null, gsc: queries.get(url)?.size ?? 0 } })),
    ...input.open
      .filter((o) => {
        const theirs = new Date(o.firstSeenAt).getTime();
        return o.id !== t.id && (theirs < mine || (theirs === mine && o.id < t.id));
      })
      .map((o): OverlapTarget => ({ kind: "topic", id: o.id, title: o.title })),
    ...input.calendar.map((c): OverlapTarget => ({ kind: "calendar", id: c.id, title: c.title })),
  ];
}

/** Add a merged topic's sources to the topic it repeats (each source once, by kind and address). */
async function mergeSources(db: Db, into: string, add: ReturnType<typeof sourcesOf>): Promise<void> {
  if (!add.length) return;
  const [row] = rowsOf<{ sources: unknown }>(await db.execute(sql`select sources from seo_topic_candidates where id = ${into}`));
  const have = sourcesOf(row?.sources);
  const seen = new Set(have.map((x) => `${x.kind ?? ""} ${x.url ?? x.ref ?? x.title ?? ""}`));
  const fresh = add.filter((x) => !seen.has(`${x.kind ?? ""} ${x.url ?? x.ref ?? x.title ?? ""}`));
  if (fresh.length) await db.execute(sql`update seo_topic_candidates set sources = coalesce(sources, '[]'::jsonb) || ${JSON.stringify(fresh)}::jsonb, updated_at = now() where id = ${into}`);
}

/** A published article by its site path ("/blog/slug"), or null. */
async function articleAt(db: Db, path: string | undefined): Promise<(ArticleRef & { url: string }) | null> {
  const m = /^\/([a-z0-9][a-z0-9-]{0,60})\/([a-z0-9][a-z0-9-]{0,200})$/.exec((path ?? "").trim().replace(/\/+$/, ""));
  if (!m) return null;
  const [row] = rowsOf<{ id: string; title: string }>(await db.execute(sql`select id, title from post where collection = ${m[1]} and slug = ${m[2]} and status = 'published' and deleted_at is null limit 1`));
  if (!row) return null;
  const origin = siteOrigin();
  return { id: String(row.id), title: String(row.title), path: `/${m[1]}/${m[2]}`, url: `${origin.protocol}//${origin.host}/${m[1]}/${m[2]}` };
}

/**
 * POST /editorial/topics/validation/result — store the verdicts of one validation run. Only topics this run still holds
 * are written (a claim taken over after its lease is not overwritten by the late run). For each topic:
 * - valid: validation_status valid; the topic stays new for schedule_topic_flow. With the Search Console check on, a
 *   topic one of the site's articles already ranks for becomes a Content audit (or Technical SEO) recommendation instead;
 * - invalid: rejected, or routed when it names a published article that should answer it (Content audit);
 * - held / failed: stays new; recovered by a later run (claimable()).
 * The original title and summary are never changed. Returns each topic's stored outcome.
 */
export async function validationResultCallback(raw: unknown, now = new Date(), deps: { kickoff?: (flow: "schedule_topic_flow", inputs: Record<string, unknown>) => Promise<{ run_id: string }> } = {}) {
  const p = resultBody.safeParse(raw ?? {});
  if (!p.success) throw invalid(p.error);
  const { runId, results } = p.data;
  const db = await getDb();
  const { getValidationSettings } = await import("./validation");
  const settings = await getValidationSettings(db);
  let sc: Awaited<ReturnType<typeof loadSearchConsole>> | null = null;
  let articles: Map<string, ArticleRef> | null = null;
  // D-343: what the opportunity score and the twelve checks need, read once per call and only when a result needs it.
  let ranking: Awaited<ReturnType<typeof import("./ranking").getRankingSettings>> | null = null;
  let categories: Set<string> | null = null;
  let newsCats: Map<string, string> | null = null;
  let open: OpenTopic[] | null = null;
  let calendar: { id: string; title: string }[] | null = null;
  const signatures = new Map<string, IntentSignature>();
  const out: { candidateId: string; stored: boolean; outcome: string; status: string | null; recommendationId: string | null; reason: string }[] = [];
  /** Valid topics a person added or edited: scheduled (and drafted) at once, D-196. */
  const mine: string[] = [];
  for (const b of results) {
    const [t] = rowsOf<TopicRow & { validation_claimed_by: string | null }>(await db.execute(sql`select * from seo_topic_candidates where id = ${b.candidateId}`));
    if (!t || t.validation_claimed_by !== runId || t.status !== "new") {
      out.push({ candidateId: b.candidateId, stored: false, outcome: b.outcome, status: t?.status ?? null, recommendationId: null, reason: !t ? "Topic not found." : t.status !== "new" ? `The topic is ${t.status} now: decided elsewhere.` : "Another run holds this topic now (this run's claim expired)." });
      continue;
    }
    const keywords = asList(t.keywords);
    let outcome: ValidationStatus = b.outcome;
    let reason = b.explanation || b.reasons[0] || (b.error ? `Validation failed: ${b.error}` : "");
    let status: "new" | "rejected" | "routed" = "new";
    let recommendationId: string | null = null;
    let verdict: Verdict | null = null;
    let target: (ArticleRef & { url: string }) | null = null;
    const checks = [...b.checks];
    const scores: JudgedScores = { ...b.scores, ...b.assessment };
    const emerging = isEmerging({ firstSeenAt: t.first_seen_at, sources: sourcesOf(t.sources), signals: t.signals }, now);
    // D-343: the measurements behind the opportunity score (search volume, keyword difficulty, Search Console), read for
    // every judged topic; a failed one has nothing to score.
    let measured: Measured | null = null;
    if (outcome !== "failed") {
      sc ??= await loadSearchConsole(db);
      articles ??= await loadArticleUrls(db);
      measured = await measure(db, t, keywords, sc, articles);
    }
    // The owner's Search Console check (D-161 rules) can turn a valid verdict into a recommendation on an existing article.
    if (outcome === "valid" && settings.enabled && !t.time_sensitive && measured && sc && articles) {
      verdict = judge({ timeSensitive: false, queries: measured.queries, rows: measured.rows, articles, searchVolume: measured.searchVolume, window: sc.window, emerging }, settings);
      checks.push(...verdict.checks.map((c) => ({ key: c.key, result: c.result, detail: c.detail })));
      recordEditorialTopicValidation(verdict.outcome);
      if (verdict.outcome !== "valid") {
        outcome = "invalid";
        reason = verdict.reason;
      }
    }
    // D-343: a valid topic that repeats an older open one is merged into it (a person's own topic never is: it is theirs).
    let duplicateOf: OpenTopic | null = null;
    let merged = false;
    if (outcome !== "failed") {
      open ??= await openTopics(db);
      duplicateOf = duplicateIn(open, t, b.improvedTitle);
      if (duplicateOf && outcome === "valid" && !personsTopic(t)) {
        outcome = "invalid";
        merged = true;
        reason = `Merged with the open topic “${duplicateOf.title}”: it covers the same subject, so its sources were added there.`;
      }
    }
    // KAN-160 (D-385): a valid topic that asks a search engine the same as a published article (routed to Content audit
    // to update it), an older open topic or a calendar entry (merged into it) is not written a second time. A person's
    // own topic keeps its verdict; the overlap is shown on it.
    let overlap: OverlapMatch | null = null;
    let intentOverlap: StoredIntentOverlap | null = null;
    let overlapArticle: (ArticleRef & { url: string }) | null = null;
    if (outcome === "valid" && !merged && measured && articles) {
      open ??= await openTopics(db);
      calendar ??= await calendarEntries(db);
      overlap = bestOverlap([t.title, b.improvedTitle], intentTargets(t, { articles, rows: measured.rows, rag: b.overlaps, open, calendar }), signatures);
      if (overlap) {
        const applied = !personsTopic(t);
        intentOverlap = storedOverlap(overlap, applied, signatures);
        recordEditorialIntentOverlap(intentOverlap.outcome);
        checks.push({ key: "intent_overlap", result: applied ? "fail" : "warning", detail: intentOverlap.reason.slice(0, 600) });
        if (applied) {
          outcome = "invalid";
          reason = intentOverlap.reason;
          const o = overlap.target;
          if (o.kind === "article") {
            const origin = siteOrigin();
            overlapArticle = { id: o.id, title: o.title, path: o.path!, url: `${origin.protocol}//${origin.host}${o.path}` };
          } else {
            merged = true;
            if (o.kind === "topic") duplicateOf = open.find((x) => x.id === o.id) ?? null;
          }
        }
      }
    }
    // D-343: a valid verdict with too few trustworthy sources waits for a person; nothing is written from thin sources.
    const sources = scores.source_availability ?? null;
    if (outcome === "valid" && sources !== null && sources < MIN_SOURCE_AVAILABILITY) {
      outcome = "held";
      reason = `Held for review: the strategist found too few trustworthy sources to write it from (${Math.round(sources * 100)}%). A person can add it anyway with a reason.`;
    }
    if (outcome === "invalid" && !merged) {
      if (verdict && verdict.outcome !== "valid" && verdict.target && (verdict.outcome === "update_existing" || verdict.outcome === "technical")) {
        const [{ getSeoSettings }, { storeCandidate }] = await Promise.all([import("../seo-intel/settings"), import("../seo-intel/recommendations")]);
        const c = recommendationFor({ id: t.id, title: t.title, summary: t.summary }, verdict, sc?.maxImpressions ?? 0);
        const rec = await storeCandidate(db, c, await getSeoSettings(), verdict.window?.[1] ?? now.toISOString().slice(0, 10));
        recommendationId = rec.id;
        if (rec.status === "created") recordSeoRecommendations(c.category, 1);
      } else if ((target = overlapArticle ?? (await articleAt(db, b.overlapPath)))) {
        const [{ getSeoSettings }, { storeCandidate }] = await Promise.all([import("../seo-intel/settings"), import("../seo-intel/recommendations")]);
        const c = researchRecommendation({ id: t.id, title: t.title, keywords }, target, { runId, reason: reason || "An existing article already covers it.", sectionHeading: "", facts: [], caveats: [], premise: undefined, substance: undefined, sources: b.evidence.map((e) => e.url) });
        const rec = await storeCandidate(db, c, await getSeoSettings(), now.toISOString().slice(0, 10));
        recommendationId = rec.id;
        if (rec.status === "created") recordSeoRecommendations(c.category, 1);
      }
      status = recommendationId ? "routed" : "rejected";
    }
    if (merged) status = "rejected";
    // D-343: the score breakdown, the topic record and the twelve checks, kept on the topic's validation.
    let opportunity: Record<string, unknown> | null = null;
    let topicChecks: ReturnType<typeof validationChecks> | null = null;
    let category: string | null = null;
    if (measured) {
      ranking ??= await (await import("./ranking")).getRankingSettings();
      categories ??= new Set(rowsOf<{ slug: string }>(await db.execute(sql`select slug from category`)).map((c) => c.slug));
      newsCats ??= await newsTopicCategories(db);
      const suggested = categories.has(b.suggestedCategory) ? b.suggestedCategory : null;
      category = categoryOf({ category: t.category ?? suggested, title: t.title, keywords, signals: t.signals ?? {} }, newsCats);
      const priority = category ? ranking.categories.priorities[category] : undefined;
      const input: OpportunityInput = {
        searchVolume: measured.searchVolume,
        keywordDifficulty: measured.keywordDifficulty,
        searchConsole: measured.searchConsole,
        scores,
        signals: withoutHistory(t.signals),
        overlapPath: b.overlapPath,
        categoryPriority: typeof priority === "number" ? priority : null,
      };
      const factors = opportunityFactors(input);
      const weights = opportunityWeightsOf(ranking);
      const o = scoreOpportunity(factors, weights);
      opportunity = { version: OPPORTUNITY_VERSION, factors, weightsAtValidation: weights, scoreAtValidation: o.score, coverage: o.coverage, explanation: o.explanation };
      topicChecks = validationChecks({
        scores,
        searchIntent: b.searchIntent,
        overlapPath: b.overlapPath,
        duplicateOf: duplicateOf ? { id: duplicateOf.id, title: duplicateOf.title } : null,
        intentOverlap,
        searchConsole: measured.searchConsole,
        demand: factors.search_demand,
        emerging,
        timeSensitive: t.time_sensitive,
        evidenceCount: b.evidence.length,
      });
    }
    const primaryKeyword = b.targetKeyword || b.keywords[0] || keywords[0] || null;
    const record = {
      originalTitle: t.title,
      improvedTitle: b.improvedTitle || null,
      primaryKeyword,
      secondaryKeywords: [...new Set(b.keywords.filter((k) => k.toLowerCase() !== primaryKeyword?.toLowerCase()))].slice(0, 10),
      suggestedCategory: category ?? (b.suggestedCategory || null),
      searchIntent: b.searchIntent || null,
      targetAudience: b.audience || null,
      articleAngle: b.angle || null,
      recommendedContentType: b.format || null,
    };
    const decision = topicOutcome({ status, validationStatus: outcome, validation: merged ? { decision: "merged" } : null });
    const old = (t.validation ?? {}) as { override?: unknown };
    const detail = {
      outcome,
      reason,
      reasons: b.reasons,
      scores: b.scores,
      confidence: b.confidence,
      format: b.format || null,
      targetKeyword: b.targetKeyword || null,
      overlapPath: target?.path ?? (b.overlapPath || null),
      // Where a routed topic's suggestion is: Technical SEO when the site's articles compete, else Content audit.
      ...(status === "routed" ? { routedTo: verdict?.outcome === "technical" ? "technical" : "content_audit" } : {}),
      checks,
      ...(verdict ? { searchConsole: storedVerdict(verdict) } : {}),
      ...(target ? { target: { path: target.path, articleId: target.id, title: target.title } } : verdict?.target ? { target: { path: verdict.target.path, articleId: verdict.target.articleId } } : {}),
      ...(old.override ? { override: old.override } : {}),
      decision,
      ...(merged && duplicateOf
        ? { mergedInto: { id: duplicateOf.id, title: duplicateOf.title } }
        : merged && overlap?.target.kind === "calendar"
          ? { mergedInto: { id: overlap.target.id, title: overlap.target.title, kind: "calendar" } }
          : {}),
      ...(intentOverlap ? { intentOverlap } : {}),
      emerging,
      record,
      ...(opportunity ? { opportunity } : {}),
      ...(topicChecks ? { topicChecks } : {}),
      runId,
      at: now.toISOString(),
    };
    // KAN-163 (D-386): the topic's content decision (create, update, merge or retire), with its reason and inputs.
    const contentDecision = decideTopic({ status, validationStatus: outcome, verdict: verdict?.outcome ?? null, merged, intentOverlap, routedTo: status === "routed" ? (verdict?.outcome === "technical" ? "technical" : "content_audit") : null });
    const done = rowsOf<{ id: string }>(
      await db.execute(sql`
        update seo_topic_candidates set validation_status = ${outcome}, status = ${status},
          improved_title = ${b.improvedTitle || null}, improved_description = ${b.improvedDescription || null}, angle = ${b.angle || null}, audience = ${b.audience || null},
          improved_keywords = ${textArray(b.keywords)}::text[], validation_score = ${b.score}, validation_explanation = ${reason || null},
          validation_evidence = ${JSON.stringify(b.evidence)}::jsonb, validation_model = ${JSON.stringify(b.model)}::jsonb, validation_error = ${outcome === "failed" ? b.error || reason || "failed" : null},
          validation = ${JSON.stringify(detail)}::jsonb, validated_at = ${now.toISOString()}::timestamptz, recommendation_id = coalesce(${recommendationId}::uuid, recommendation_id),
          decided_at = case when ${status} <> 'new' then ${now.toISOString()}::timestamptz else decided_at end, ${topicDecisionColumns(contentDecision)}
          validation_claimed_by = null, validation_claimed_at = null, updated_at = now()
        where id = ${t.id} and validation_claimed_by = ${runId} and status = 'new'
        returning id`),
    );
    if (done.length && status !== "new") {
      // The content idea it came from is not suggested again.
      const ideas = sourcesOf(t.sources).filter((s) => s.kind === "content_idea" && typeof s.ref === "string" && UUID_RE.test(s.ref)).map((s) => s.ref!);
      if (ideas.length) await db.execute(sql`update seo_content_ideas set status = 'dismissed', updated_at = now() where id = any(${uuidArray(ideas)}::uuid[]) and status in ('new', 'saved')`);
      if (status === "routed") await audit({ label: "editorial-automation" }, "editorial.topic.routed", t.id, { recommendationId, article: target?.path ?? verdict?.target?.path ?? null, runId, ...(intentOverlap ? { intentOverlap: { score: intentOverlap.score } } : {}) });
      if (merged && duplicateOf) {
        await mergeSources(db, duplicateOf.id, sourcesOf(t.sources));
        await audit({ label: "editorial-automation" }, "editorial.topic.merged", t.id, { into: duplicateOf.id, runId, ...(intentOverlap ? { intentOverlap: { score: intentOverlap.score } } : {}) });
      } else if (merged && overlap?.target.kind === "calendar") {
        await audit({ label: "editorial-automation" }, "editorial.topic.merged", t.id, { into: overlap.target.id, kind: "calendar", runId, intentOverlap: { score: intentOverlap?.score ?? null } });
      }
    }
    if (done.length && (outcome === "valid" || outcome === "held") && status === "new") open?.push({ id: t.id, title: b.improvedTitle || t.title, original: t.title, firstSeenAt: t.first_seen_at, status, validationStatus: outcome });
    if (done.length) recordEditorialTopicValidation(outcome);
    if (done.length && contentDecision) recordContentDecision("topic", contentDecision.decision);
    if (done.length && outcome === "valid" && status === "new" && personsTopic(t)) mine.push(t.id);
    out.push({ candidateId: t.id, stored: done.length > 0, outcome, status: done.length ? status : t.status, recommendationId, reason });
  }
  const scheduling = mine.length ? await scheduleNow(mine, deps.kickoff) : null;
  const [v] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_topic_candidates where status = 'new' and validation_status = 'valid' and calendar_id is null`));
  return { results: out, validUnscheduled: Number(v?.n ?? 0), ...(scheduling ? { scheduling } : {}) };
}

/**
 * D-196: a topic a person added or edited is scheduled as soon as it is valid: schedule_topic_flow for just those topics
 * (it gives them a calendar entry and starts the draft). When the agent cannot start it, the topics stay valid and the
 * next scheduling run takes them; nothing is lost.
 */
async function scheduleNow(candidateIds: string[], start?: (flow: "schedule_topic_flow", inputs: Record<string, unknown>) => Promise<{ run_id: string }>): Promise<{ candidateIds: string[]; runId: string | null; error?: string }> {
  try {
    start ??= async (flow, inputs) => (await import("../seo-agent/client")).kickoff(flow, inputs, { actor: "editorial-automation" });
    const r = await start("schedule_topic_flow", { candidate_ids: candidateIds.slice(0, 20), actor: "editorial-automation" });
    log.info("person's topics valid: scheduling now", { operation: "editorial_validation", outcome: `${candidateIds.length} topics`, runId: r.run_id });
    return { candidateIds, runId: r.run_id };
  } catch (err) {
    log.warn("person's topics valid but scheduling did not start", { operation: "editorial_validation", err });
    return { candidateIds, runId: null, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
  }
}

/**
 * A person vouches for a topic (Topics → Add anyway, with a reason): it counts as valid, so schedule_topic_flow may take
 * it; the override is kept on its validation. A rejected or routed topic comes back as new.
 */
export async function vouchForTopic(id: string, reason: string, actor: { id: string | null; label: string }, db?: Db, now = new Date()): Promise<void> {
  db ??= await getDb();
  const override = { by: actor.label, at: now.toISOString(), reason };
  const [before] = rowsOf<{ status: string; validation_status: ValidationStatus; validation: Record<string, unknown> | null }>(await db.execute(sql`select status, validation_status, validation from seo_topic_candidates where id = ${id}`));
  // D-343: what validation had decided before the person overrode it, kept with their reason.
  const from = before ? { status: before.status, validationStatus: before.validation_status, outcome: topicOutcome({ status: before.status, validationStatus: before.validation_status, validation: before.validation }) } : null;
  const decision = { action: "override", ...override, from };
  const done = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_topic_candidates set status = 'new', validation_status = 'valid', decided_at = null, validation_claimed_by = null, validation_claimed_at = null,
        validation_explanation = ${`Added anyway by ${actor.label}${reason ? `: ${reason}` : "."}`},
        validation = jsonb_set(jsonb_set(coalesce(validation, '{}'::jsonb), '{override}', ${JSON.stringify(override)}::jsonb), '{editorDecision}', ${JSON.stringify(decision)}::jsonb),
        validated_at = ${now.toISOString()}::timestamptz, updated_at = now()
      where id = ${id} and status in ('new', 'rejected', 'routed') returning id`),
  );
  if (!done.length) throw new CallbackError("That topic cannot be added now.", 409, "conflict");
  await audit({ id: actor.id, label: actor.label }, "editorial.topic.override", id, { reason: reason || null, before: from, after: { status: "new", validationStatus: "valid", outcome: "valid" } });
}

// --- Topics a person adds or edits (D-196) ---------------------------------------------------------------------------

/**
 * What a person asked for when adding a topic by hand (Editorial → Calendar → Add an item): kept on the topic as
 * signals.manual, so the calendar entry it gets once valid has the date, time, category, keyword and notes they chose.
 */
export type ManualRequest = { by: string; at: string; targetDate?: string; targetTime?: string; category?: string; notes?: string; primaryKeyword?: string };
export const MANUAL_SOURCE = "manual";

export function manualOf(t: { signals: Record<string, unknown> | null }): ManualRequest | null {
  const m = t.signals?.manual;
  return m && typeof m === "object" && !Array.isArray(m) ? (m as ManualRequest) : null;
}

export { personsTopic };

/** A person decided this topic: added or edited it, or vouched for it (Add anyway / Mark valid). */
export function chosenByPerson(t: { signals: Record<string, unknown> | null; validation?: Record<string, unknown> | null }): boolean {
  return personsTopic(t) || Boolean(t.validation?.override);
}

/**
 * D-196: Add an item no longer writes the calendar directly. The topic is stored in seo_topic_candidates (source
 * manual) and validated like a discovered one: valid → a calendar entry on the chosen date (or the next free slot) and
 * its draft; invalid → Topics → Invalid, where a person can edit it and validate it again or mark it valid. A title
 * that repeats an open calendar entry or a recent article is invalid at once (no model call). A title already among the
 * topics is refused (409) with where it is.
 */
export async function addManualTopic(
  input: { title: string; category?: string; targetDate?: string; targetTime?: string; notes?: string; primaryKeyword?: string },
  actor: { id: string | null; label: string },
  now = new Date(),
): Promise<{ candidateId: string; status: "new" | "rejected"; validationStatus: "new" | "invalid"; reason: string | null }> {
  if (input.title.trim().length > TITLE_MAX) throw new CallbackError(titleTooLong(input.title.trim().length), 400, "invalid");
  const db = await getDb();
  const [{ topicFingerprint }, { isNearDuplicateTitle }] = await Promise.all([import("./x-api"), import("../seo-intel/editorial")]);
  const fp = topicFingerprint(input.title);
  let [existing] = rowsOf<{ id: string; status: string; validation_status: string }>(await db.execute(sql`select id, status, validation_status from seo_topic_candidates where fingerprint = ${fp} limit 1`));
  if (existing && (await readdable(db, existing, actor))) existing = undefined;
  if (existing) {
    const where = existing.status === "scheduled" ? "on the calendar" : existing.status === "trashed" ? "in Topics → Trash with its article: restore it there" : existing.validation_status === "invalid" ? "under Topics → Invalid" : `under Topics (${existing.status}, ${existing.validation_status})`;
    throw new CallbackError(existing.status === "trashed" ? `This topic is already ${where}.` : `This topic is already ${where}: edit it there.`, 409, "conflict");
  }
  const manual: ManualRequest = {
    by: actor.label,
    at: now.toISOString(),
    ...(input.targetDate ? { targetDate: input.targetDate, ...(input.targetTime ? { targetTime: input.targetTime } : {}) } : {}),
    ...(input.category ? { category: input.category } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.primaryKeyword ? { primaryKeyword: input.primaryKeyword } : {}),
  };
  const dup = isNearDuplicateTitle(input.title, await takenTitles(db));
  const reason = dup ? `Repeats “${dup}” (on the calendar, or published or scheduled in the last year).` : null;
  const validation = dup ? { outcome: "invalid", reason, reasons: [reason], checks: [{ key: "duplicate", result: "fail", detail: reason }], at: now.toISOString(), by: "add-an-item" } : null;
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_topic_candidates (fingerprint, title, summary, keywords, category, time_sensitive, sources, signals, first_run_id, last_run_id, status, validation_status,
        validation_explanation, validation, validated_at, decided_at)
      values (${fp}, ${input.title}, ${input.notes ?? ""}, ${textArray(input.primaryKeyword ? [input.primaryKeyword] : [])}::text[], ${input.category ?? null}, false,
        ${JSON.stringify([{ kind: MANUAL_SOURCE, ref: actor.label }])}::jsonb, ${JSON.stringify({ manual })}::jsonb, ${MANUAL_SOURCE}, ${MANUAL_SOURCE},
        ${dup ? "rejected" : "new"}, ${dup ? "invalid" : "new"}, ${reason}, ${validation ? JSON.stringify(validation) : null}::jsonb,
        ${dup ? now.toISOString() : null}::timestamptz, ${dup ? now.toISOString() : null}::timestamptz)
      on conflict (fingerprint) do nothing returning id`),
  );
  if (!row) throw new CallbackError("This topic was just added: look under Topics.", 409, "conflict");
  await audit({ id: actor.id, label: actor.label }, "editorial.topic.manual", row.id, { title: input.title, targetDate: input.targetDate ?? null, invalid: reason });
  return { candidateId: row.id, status: dup ? "rejected" : "new", validationStatus: dup ? "invalid" : "new", reason };
}

/**
 * KAN-115: a person adds again a topic they deleted. A deleted topic keeps its row (and its title's fingerprint) so
 * discovery never finds it again (D-213), and that also refused a person's own add ("already under Topics (deleted)").
 * When a person adds it:
 *   - deleted for good → the old row is set aside (its fingerprint becomes `readded:<id>`; the row and its history stay)
 *     and the topic is added fresh;
 *   - in the trash without an article (never drafted) → it is deleted for good first, as Topics → Delete forever does
 *     (its calendar item too), then the same;
 *   - in the trash with an article, or anything else → refused as before: restore it from the trash instead.
 * Returns true when the title is free now.
 */
async function readdable(db: Db, t: { id: string; status: string }, actor: { id: string | null; label: string }): Promise<boolean> {
  if (t.status === "trashed") {
    const [l] = rowsOf<{ post_id: string | null }>(await db.execute(sql`select c.post_id from seo_topic_candidates x left join seo_editorial_calendar c on c.id = x.calendar_id where x.id = ${t.id}`));
    if (l?.post_id) return false;
    const { deleteTopicForever } = await import("./trash");
    await deleteTopicForever(t.id, { id: actor.id ?? "", role: "admin", label: actor.label });
    t.status = "deleted";
  }
  if (t.status !== "deleted") return false;
  const done = rowsOf<{ id: string }>(await db.execute(sql`update seo_topic_candidates set fingerprint = ${`readded:${t.id}`}, updated_at = now() where id = ${t.id} and status = 'deleted' returning id`));
  if (done.length) await audit({ id: actor.id, label: actor.label }, "editorial.topic.readded", t.id, {});
  return done.length > 0;
}

/**
 * Topics → Edit (D-196): a person rewrites a topic that is not on the calendar (any status but scheduled or expired) and,
 * with `revalidate`, sends it back to be validated (new, attempts reset). The words found first are kept once in
 * signals.edited.original; the validator's improved title and description are cleared so the person's words show.
 */
export async function editTopic(id: string, input: { title: string; description: string; keyword?: string; category?: string | null; angle?: string }, actor: { id: string | null; label: string }, opts: { revalidate?: boolean } = {}, now = new Date()): Promise<void> {
  const db = await getDb();
  const lease = new Date(now.getTime() - VALIDATION_LEASE_MINUTES * 60_000).toISOString();
  const [t] = rowsOf<{ title: string; summary: string; signals: Record<string, unknown> | null; status: string; validation_claimed_by: string | null; validation_claimed_at: string | null }>(
    await db.execute(sql`select title, summary, signals, status, validation_claimed_by, validation_claimed_at from seo_topic_candidates where id = ${id}`),
  );
  if (!t) throw new CallbackError("Topic not found.", 404, "not_found");
  if (!["new", "rejected", "routed"].includes(t.status)) throw new CallbackError(`This topic is ${t.status}: it cannot be edited now.`, 409, "conflict");
  // D-280: a topic's title becomes the post's, so a new title takes the post's limit; never cut silently. A title stored
  // before the limit may stay while other fields change (it is fitted at a word when it reaches the calendar).
  if (input.title !== t.title && input.title.trim().length > TITLE_MAX) throw new CallbackError(titleTooLong(input.title.trim().length), 400, "invalid");
  if (t.validation_claimed_by && t.validation_claimed_at && new Date(t.validation_claimed_at).toISOString() >= lease) throw new CallbackError("A validation run is looking at this topic now: try again when it has finished.", 409, "conflict");
  const prev = (t.signals?.edited ?? null) as { original?: { title: string; summary: string } } | null;
  const edited = { by: actor.label, at: now.toISOString(), original: prev?.original ?? { title: t.title, summary: t.summary } };
  // D-213 (KAN-63): the target keyword goes first in keywords (the rest are kept); category and angle when given.
  const keyword = input.keyword?.trim().toLowerCase() || null;
  const done = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_topic_candidates set title = ${input.title}, summary = ${input.description}, improved_title = null, improved_description = null,
        ${keyword ? sql`keywords = array_prepend(${keyword}::text, array_remove(coalesce(keywords, '{}'::text[]), ${keyword}::text)),` : sql``}
        ${input.category !== undefined ? sql`category = ${input.category || null},` : sql``}
        ${input.angle !== undefined ? sql`angle = ${input.angle.trim() || null},` : sql``}
        signals = jsonb_set(coalesce(signals, '{}'::jsonb), '{edited}', ${JSON.stringify(edited)}::jsonb), updated_at = now()
        ${opts.revalidate ? sql`, status = 'new', validation_status = 'new', validation_attempts = 0, validation_error = null, decided_at = null, validation_claimed_by = null, validation_claimed_at = null` : sql``}
      where id = ${id} and status in ('new', 'rejected', 'routed') returning id`),
  );
  if (!done.length) throw new CallbackError("This topic changed meanwhile: reload and try again.", 409, "conflict");
  await audit({ id: actor.id, label: actor.label }, "editorial.topic.edit", id, { title: input.title, keyword, category: input.category ?? undefined, angle: input.angle ?? undefined, revalidate: Boolean(opts.revalidate) });
}

// --- Scheduling -----------------------------------------------------------------------------------------------------

/** D-340: a topic whose scheduling failed waits this long before it is tried again, doubling with each failure in a row. */
export const SCHEDULE_RETRY_BASE_MINUTES = 15;
export const SCHEDULE_RETRY_MAX_MINUTES = 24 * 60;
export const scheduleRetryMinutes = (failures: number) => Math.min(SCHEDULE_RETRY_MAX_MINUTES, SCHEDULE_RETRY_BASE_MINUTES * 2 ** Math.max(0, failures - 1));

function schedulable(now: Date) {
  const lease = new Date(now.getTime() - SCHEDULE_LEASE_MINUTES * 60_000).toISOString();
  // D-340: a topic that failed to schedule waits out its back-off, so it never keeps the other valid topics off the
  // calendar run after run (with one topic per run, the top-ranked one failing every time used to block them all).
  return sql`t.status = 'new' and t.validation_status = 'valid' and t.calendar_id is null and (t.schedule_claimed_by is null or t.schedule_claimed_at < ${lease}::timestamptz)
    and (t.schedule_retry_at is null or t.schedule_retry_at <= ${now.toISOString()}::timestamptz)`;
}

/**
 * How many valid topics wait for a calendar date, for the event trigger after find_content_topics_flow (Phase 5): every
 * hourly discovery run reconsiders the valid backlog, even when it found nothing new and nothing went to validation, so
 * a waiting topic never sits until the next validation run. 0 while a schedule run holds live claims (that run takes
 * them; no second run piles up behind it) and 0 when topics wait for validation (scheduling follows that run instead).
 */
export async function scheduleWaiting(db?: Db, now = new Date()): Promise<number> {
  db ??= await getDb();
  const lease = new Date(now.getTime() - SCHEDULE_LEASE_MINUTES * 60_000).toISOString();
  const [r] = rowsOf<{ n: number; busy: boolean }>(
    await db.execute(sql`
      select (select count(*)::int from seo_topic_candidates t where ${schedulable(now)}) as n,
        exists (select 1 from seo_topic_candidates where status = 'new' and calendar_id is null and schedule_claimed_by is not null and schedule_claimed_at >= ${lease}::timestamptz) as busy`),
  );
  return r?.busy ? 0 : Number(r?.n ?? 0);
}

const candidatesBody = z.object({
  runId: z.string().min(1).max(100),
  candidateIds: z.array(z.string().uuid()).max(20).default([]),
  /** KAN-239: the 30-minute schedule's precheck: whether a run would have anything to do, read only (nothing claimed). */
  peek: z.boolean().optional(),
});

/** KAN-239: why a timed scheduling run has nothing to do now, or null to start it (the schedule's precheck). */
export function schedulePeekReason(waiting: number, paused: boolean, pauseReason = ""): string | null {
  if (paused) return `Editorial automation is paused${pauseReason ? `: ${pauseReason}` : ""}. Timed scheduling waits for Resume.`;
  if (waiting <= 0) return "No valid topic waits for a date.";
  return null;
}

/**
 * KAN-239: POST /editorial/topics/schedule/candidates with `peek: true` — the 30-minute schedule's precheck (seo-agent
 * app/schedules.py schedule_precheck): how many valid topics wait for a date and whether editorial automation is paused,
 * read only. `due` false: the timed run is skipped (no run pod). A person's Schedule and the event triggers never peek.
 */
export async function schedulePeekCallback(raw: unknown, now = new Date()) {
  const r = candidatesBody.safeParse(raw ?? {});
  if (!r.success) throw invalid(r.error);
  const db = await getDb();
  const [{ getEditorialSettings }, waiting] = await Promise.all([import("./settings"), scheduleWaiting(db, now)]);
  const editorial = await getEditorialSettings();
  const reason = schedulePeekReason(waiting, editorial.paused, editorial.pauseReason);
  return { peek: true as const, waiting, paused: editorial.paused, due: reason === null, reason };
}

/**
 * POST /editorial/topics/schedule/candidates — every valid topic not on the calendar yet (newest 500), with what the
 * ranking needs: the validator's scores, the sources' signals, keyword metrics, the category and the owner's priority
 * for it. `existingTitles` for the duplicate penalty; `maxPerRun` is at most five, or "all" when the owner chose all
 * valid topics (D-189: no per-run cap; the flow commits them five at a time).
 */
export async function scheduleCandidatesCallback(raw: unknown, now = new Date()) {
  const r = candidatesBody.safeParse(raw ?? {});
  if (!r.success) throw invalid(r.error);
  const db = await getDb();
  const rows = rowsOf<TopicRow>(
    await db.execute(sql`
      select t.* from seo_topic_candidates t where ${schedulable(now)} ${r.data.candidateIds.length ? sql`and t.id = any(${uuidArray(r.data.candidateIds)}::uuid[])` : sql``}
      order by t.validation_score desc nulls last, t.last_seen_at desc limit 500`),
  );
  const { getRankingSettings } = await import("./ranking");
  const [settings, titles, cats] = await Promise.all([getRankingSettings(), takenTitles(db), newsTopicCategories(db)]);
  const metrics = await keywordMetrics(db, rows.flatMap((t) => queriesOf(t.improved_title ?? t.title, [...asList(t.keywords), ...asList(t.improved_keywords)])));
  const opportunityWeights = opportunityWeightsOf(settings);
  // KAN-166 (D-387): the run's capacity (read only); the agent schedules at most capacity.cap topics.
  const cap = await runCapacity(db, r.data.runId, perRunCap(settings.selection.maxPerRun), settings, now, { slots: true });
  return {
    now: now.toISOString(),
    topics: rows.map((t) => {
      const keywords = [...new Set([...asList(t.improved_keywords), ...asList(t.keywords)])];
      const signals = withoutHistory(t.signals);
      const manual = manualOf(t);
      const category = manual?.category ?? categoryOf({ category: t.category, title: t.title, keywords, signals }, cats);
      const v = (t.validation ?? {}) as { scores?: Record<string, number | null>; overlapPath?: string | null; override?: unknown; format?: string | null };
      return {
        id: t.id,
        title: personsTopic(t) ? t.title : t.improved_title || t.title,
        originalTitle: t.title,
        keywords,
        category,
        // A person's own topic is never refused for its category (D-196).
        allowed: chosenByPerson(t) || !settings.categories.allowed.length || (category !== null && settings.categories.allowed.includes(category)),
        timeSensitive: t.time_sensitive,
        signals,
        sourceKinds: [...new Set(sourcesOf(t.sources).map((s) => String(s.kind ?? "")))].filter(Boolean),
        firstSeenAt: iso(t.first_seen_at),
        lastSeenAt: iso(t.last_seen_at),
        validationScore: t.validation_score === null ? null : Number(t.validation_score),
        scores: v.scores ?? {},
        overlapPath: v.overlapPath ?? null,
        // Phase 06 (D-350): the article format the validator suggested, one of the editorial strategy's rules.
        format: typeof v.format === "string" ? v.format : null,
        vouched: chosenByPerson(t),
        keywordMetrics: queriesOf(t.improved_title ?? t.title, keywords).map((q) => metrics.get(q)).filter((m): m is KeywordMetricRow => Boolean(m)).slice(0, 8),
        // D-343: the explainable opportunity score under the owner's current weights (null: validated before Phase 05).
        // Phase 06 (D-350): schedule_topic_flow averages it into the SEO opportunity factor (method weights-v2).
        opportunity: opportunityOf(t.validation, opportunityWeights),
      };
    }),
    existingTitles: titles.slice(0, 500),
    priorities: settings.categories.priorities,
    maxPerRun: perRunCap(settings.selection.maxPerRun),
    capacity: capacityPayload(cap),
    // Phase 06: with Spread categories on, the run's selection takes one topic per category first, as its slots do.
    spreadCategories: settings.spreadCategories,
    weights: TOPIC_WEIGHTS,
    opportunityWeights,
  };
}

/** A topic's opportunity score from its stored factors (D-343), or null when it has none. */
function opportunityOf(validation: unknown, weights: ReturnType<typeof opportunityWeightsOf>) {
  const f = factorsOf((validation as { opportunity?: unknown } | null)?.opportunity);
  if (!f) return null;
  const o = scoreOpportunity(f, weights);
  return { score: o.score, coverage: o.coverage, unavailable: o.unavailable, explanation: o.explanation };
}

/** What schedule_topic_flow may select in one run: the owner's cap (at most five; empty: five), or "all". */
export function perRunCap(maxPerRun: number | typeof ALL_VALID_TOPICS | null): number | typeof ALL_VALID_TOPICS {
  return maxPerRun === ALL_VALID_TOPICS ? ALL_VALID_TOPICS : Math.min(MAX_SCHEDULED_PER_RUN, maxPerRun ?? MAX_SCHEDULED_PER_RUN);
}

/** Phase 06 (D-350): the editorial strategies schedule_topic_flow assigns by fixed rules (seo-agent app/topic_ranking.py). */
export const EDITORIAL_STRATEGIES = ["breaking_news", "content_refresh", "product_announcement", "technical_tutorial", "cluster_completion", "evergreen"] as const;
export type EditorialStrategy = (typeof EDITORIAL_STRATEGIES)[number];

const factorRecord = z.partialRecord(z.enum(TOPIC_FACTORS), z.number().min(0).max(1).nullable());
const commitBody = z.object({
  runId: z.string().min(1).max(100),
  method: z.string().trim().min(1).max(60),
  ranked: z
    .array(
      z.object({
        candidateId: z.string().uuid(),
        /** Phase 06: absent from runs of an older SEO agent. */
        strategy: z.enum(EDITORIAL_STRATEGIES).optional(),
        score: z.number().min(0).max(1),
        factors: factorRecord,
        contributions: factorRecord,
        penalties: z.array(z.object({ kind: z.string().max(40), multiplier: z.number().min(0).max(1), detail: z.string().max(400) })).max(10).default([]),
        explanation: z.string().trim().min(1).max(2000),
      }),
    )
    .max(500),
  /** The topics to schedule, best first (the ranking's top, at most five a request; "all valid topics" sends several). */
  selected: z.array(z.string().uuid()).max(MAX_SCHEDULED_PER_RUN),
});

/** The brief a scheduled topic's calendar entry starts with: the validator's improved words, the original kept. */
function briefOf(t: TopicRow, explanation: string, score: number, method: string, runId: string) {
  const keywords = asList(t.improved_keywords);
  const v = (t.validation ?? {}) as { targetKeyword?: string | null; format?: string | null; scores?: unknown; reason?: string };
  const primary = v.targetKeyword || keywords[0] || "";
  const evidence = (Array.isArray(t.validation_evidence) ? t.validation_evidence : []).filter((e) => /^https:\/\//.test(e.url));
  const sources = [...sourcesOf(t.sources).filter((s) => s.url && /^https:\/\//.test(s.url)).map((s) => ({ title: s.title || s.url!, url: s.url!, publisher: s.publisher || "" })), ...evidence.map((e) => ({ title: e.title || e.url, url: e.url, publisher: "" }))]
    .filter((s, i, all) => all.findIndex((o) => o.url === s.url) === i)
    .slice(0, 10);
  return {
    intent: "",
    audience: t.audience ?? "",
    gap: t.angle ?? "",
    angle: t.angle ?? "",
    outline: [],
    targetKeyword: primary,
    primaryKeyword: primary,
    secondaryKeywords: keywords.filter((k) => k !== primary).slice(0, 10),
    supportingQueries: keywords.filter((k) => k !== primary).slice(0, 10),
    seoOpportunity: t.validation_explanation ?? "",
    collection: t.time_sensitive ? "news" : "blog",
    tags: keywords.slice(0, 6),
    sources,
    format: v.format ?? null,
    topic: { candidateId: t.id, originalTitle: t.title, originalSummary: t.summary, description: t.improved_description ?? "", score, method, explanation, runId, validation: { outcome: t.validation_status, reason: t.validation_explanation ?? "", score: t.validation_score, scores: v.scores ?? null } },
    assignedFlow: "content_research_agent_flow",
  };
}

/**
 * POST /editorial/topics/schedule/commit — one schedule_topic_flow run's decision:
 * 1. every ranked topic's score, factors and explanation are stored (an unselected one stays valid and eligible);
 * 2. the selected topics (at most five) are claimed atomically (FOR UPDATE SKIP LOCKED): a topic another run or a person
 *    is scheduling right now is skipped, never scheduled twice;
 * 3. each claimed topic, best first, gets the earliest publication slot the publishing settings allow (times of day,
 *    per day, per week, minimum gap; evergreen topics after the preparation lead) under one advisory lock, a calendar
 *    entry (fingerprint topic:<id>, so a retry finds it) and status scheduled. A topic with no slot in the next 90 days
 *    is released and stays eligible. Nothing is drafted here.
 */
export async function scheduleCommitCallback(raw: unknown, now = new Date()) {
  const r = commitBody.safeParse(raw ?? {});
  if (!r.success) throw invalid(r.error);
  const { runId, method, ranked, selected } = r.data;
  const db = await getDb();
  for (const x of ranked) {
    await db.execute(sql`
      update seo_topic_candidates set score = ${x.score}, factors = ${JSON.stringify({ values: x.factors, contributions: x.contributions, penalties: x.penalties, weights: TOPIC_WEIGHTS, ...(x.strategy ? { strategy: x.strategy } : {}) })}::jsonb,
        explanation = ${x.explanation}, model_version = ${method}, updated_at = now()
      where id = ${x.candidateId} and status = 'new' and validation_status = 'valid'`);
  }
  const [{ getEditorialSettings }, pipeline, cal, { getRankingSettings }] = await Promise.all([import("./settings"), import("./pipeline"), import("../seo-intel/calendar"), import("./ranking")]);
  const [editorial, ranking] = await Promise.all([getEditorialSettings(), getRankingSettings()]);
  // Phase 06 (G-CFG-1): the owner's per-run limit holds here too, not only in the agent: a run's commits together
  // schedule at most that many topics (counted from the calendar entries this run made). "All valid topics" has none.
  const cap = perRunCap(ranking.selection.maxPerRun);
  // KAN-166 (D-387): the owner's cap lowered by capacity (open drafts, drafting runs, the LiteLLM budget). Read here to
  // claim no more than fits, and again under the schedule lock for each topic, so two commits at once never exceed it.
  const costPerArticleUsd = await averageArticleCostUsd(db, now);
  const pre = await runCapacity(db, runId, cap, ranking, now, { costPerArticleUsd, editorial });
  const before = pre.inputs.scheduledThisRun;
  const byOwner = pre.limitedBy === "owner" || pre.limitedBy === null;
  const room = pre.cap === null ? MAX_SCHEDULED_PER_RUN : Math.min(MAX_SCHEDULED_PER_RUN, pre.cap);
  const want = selected.slice(0, room);
  const overCap = selected.slice(want.length, MAX_SCHEDULED_PER_RUN);
  if (overCap.length) {
    const why = byOwner ? ` Waiting: this run's limit of ${cap} topic${cap === 1 ? "" : "s"} was reached; it is considered again in the next run.` : ` ${capacityWaiting(pre)}`;
    await db.execute(sql`update seo_topic_candidates set explanation = left(coalesce(explanation, '') || ${why}, 2400), updated_at = now()
      where id = any(${uuidArray(overCap)}::uuid[]) and status = 'new' and validation_status = 'valid'`);
    log.warn("selected topics over the run's limit were left waiting", { operation: "editorial_schedule", outcome: "over_cap", runId, count: overCap.length });
  }
  const claimed = want.length
    ? new Set(
        rowsOf<{ id: string }>(
          await db.execute(sql`
            update seo_topic_candidates t set schedule_claimed_by = ${runId}, schedule_claimed_at = ${now.toISOString()}::timestamptz, updated_at = now()
            from (select t.id from seo_topic_candidates t where ${schedulable(now)} and t.id = any(${uuidArray(want)}::uuid[]) for update skip locked) p
            where t.id = p.id returning t.id`),
        ).map((x) => x.id),
      )
    : new Set<string>();
  const skipped = [
    ...want.filter((id) => !claimed.has(id)).map((id) => ({ candidateId: id, reason: "Another run or a person is scheduling it, or it is no longer valid and unscheduled." })),
    ...overCap.map((id) => ({ candidateId: id, reason: byOwner ? `This run's limit of ${cap} topics was reached; it waits for the next run.` : pre.reason })),
  ];
  const scheduled: { candidateId: string; calendarId: string; targetDate: string; targetTime: string; at: string }[] = [];
  let last = pre;
  const noSlot: { candidateId: string; reason: string }[] = [];
  const release = (id: string) => db.execute(sql`update seo_topic_candidates set schedule_claimed_by = null, schedule_claimed_at = null where id = ${id} and schedule_claimed_by = ${runId}`);
  for (const id of want.filter((x) => claimed.has(x))) {
    const x = ranked.find((y) => y.candidateId === id);
    try {
      const done = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${SCHEDULE_LOCK})`);
        const [t] = rowsOf<TopicRow & { schedule_claimed_by: string | null }>(await tx.execute(sql`select * from seo_topic_candidates where id = ${id}`));
        if (!t || t.schedule_claimed_by !== runId) return null;
        // KAN-166: capacity again, under the lock: what other commits scheduled a moment ago counts.
        const held = await runCapacity(tx as unknown as Db, runId, cap, ranking, now, { costPerArticleUsd, editorial });
        if (held.cap === 0) return { kind: "full", full: held } as const;
        const keywords = asList(t.keywords);
        const manual = manualOf(t);
        // D-208: a topic returned from the calendar keeps its item's notes and target keyword.
        const fromCalendar = calendarOriginOf(t);
        const primaryKeyword = manual?.primaryKeyword ?? fromCalendar?.primaryKeyword;
        const category = manual?.category ?? categoryOf({ category: t.category, title: t.title, keywords, signals: withoutHistory(t.signals) }, await newsTopicCategories(tx as unknown as Db));
        // Evergreen topics leave time to prepare when a preparation lead is set; news takes the earliest slot.
        const lead = !t.time_sensitive && editorial.preparation.leadHours !== null ? editorial.preparation.leadHours * 3_600_000 : pipeline.MIN_LEAD_MS;
        // D-196: a topic added by hand keeps the date (and time) the person chose: with a time, that moment; with a date
        // only, the first free publishing slot from that day on. Without a date it is placed like any other topic.
        const planned = manual?.targetDate ? pipeline.earliestFor({ target_date: manual.targetDate, target_time: manual.targetTime ?? null }, editorial, now) : null;
        // Dated calendar entries count as taken too, so the topics of one run (and earlier runs) never share a slot.
        const slot =
          planned && manual?.targetTime
            ? planned
            : await pipeline.proposeSlot(editorial, planned ?? new Date(now.getTime() + lead), null, tx as unknown as Db, { calendarTaken: true, ...(ranking.spreadCategories && category && !manual ? { category } : {}) });
        if (!slot) return { slot: null } as const;
        const targetDate = cal.istDateOf(slot.toISOString());
        const targetTime = cal.istTimeOf(slot.toISOString());
        const explanation = x?.explanation ?? "Scheduled by schedule_topic_flow.";
        const score = x?.score ?? 0;
        const brief = briefOf(t, explanation, score, method, runId);
        if (x?.strategy) Object.assign(brief, { strategy: x.strategy });
        if (primaryKeyword) Object.assign(brief, { primaryKeyword, targetKeyword: primaryKeyword });
        // A person's topic keeps its title as written; a discovered one takes the validator's improved title (D-196).
        // D-280: the calendar item takes the post's limit (110). A longer title (stored before the limit) is fitted at a
        // word, never mid-word, and the words as written stay in the brief (originalTitle). A person's title is marked
        // titleFixed: the drafting crew may not reword it.
        // Phase 06: a news job's story shows as News desk on the Calendar (Source filter) when it is a news post, and the
        // job's author owns the entry, so the editorial tick writes the draft as them (automationActor prefers the owner).
        // An "article" job's story stays a discovery topic: the source "news" would make it time-sensitive.
        const { newsJobOf, newsAuthorUserId } = await import("./news-topics");
        const newsJob = manual ? null : newsJobOf(t.signals);
        const newsOwner = newsJob ? await newsAuthorUserId(tx as unknown as Db, newsJob.author) : null;
        if (newsJob) Object.assign(brief, { newsJob: { jobId: newsJob.jobId, jobName: newsJob.jobName, output: newsJob.output } });
        const persons = personsTopic(t);
        const chosen = persons ? t.title : t.improved_title || t.title;
        const fitted = fitTitle(chosen.length >= 5 ? chosen : t.title);
        Object.assign(brief, persons ? { titleFixed: true } : {}, fitted.shortened ? { originalTitle: chosen } : {});
        const created = await cal.createItemWithMeta(
          {
            title: fitted.title,
            ...(category ? { category } : {}),
            targetDate,
            targetTime,
            notes: [manual?.notes ?? fromCalendar?.notes ?? "", t.validation_explanation ?? "", t.improved_description ?? ""].filter(Boolean).join("\n\n").slice(0, 2000),
            ...(primaryKeyword ? { primaryKeyword } : {}),
          },
          {
            fingerprint: `topic:${id}`,
            source: manual ? MANUAL_SOURCE : newsJob && t.time_sensitive ? "news" : "discovery",
            actor: manual ? manual.by : "schedule_topic_flow",
            ...(newsOwner ? { ownerId: newsOwner } : {}),
            kind: "editorial_idea",
            cluster: brief.primaryKeyword || null,
            priorityScore: score,
            priorityBand: score >= 0.7 ? "high" : score >= 0.4 ? "medium" : "low",
            selected: { candidateId: id, score, method, explanation },
            brief,
            evidence: [{ metric: "topic_score", period: "current", value: Math.round(score * 100), source: "ranking" }],
          },
          tx as unknown as Db,
        );
        const calendarId = created ?? rowsOf<{ id: string }>(await tx.execute(sql`select id from seo_editorial_calendar where fingerprint = ${`topic:${id}`}`))[0]?.id ?? null;
        if (!calendarId) throw new Error("the calendar entry could not be created");
        await tx.execute(sql`
          update seo_topic_candidates set status = 'scheduled', calendar_id = ${calendarId}, scheduled_for = ${slot.toISOString()}::timestamptz, planned_at = now(), decided_at = now(),
            selected_by = 'schedule_topic_flow', schedule_claimed_by = null, schedule_claimed_at = null, schedule_failures = 0, schedule_retry_at = null, schedule_error = null, updated_at = now()
          where id = ${id}`);
        return { slot, calendarId, targetDate, targetTime } as const;
      });
      if (!done) skipped.push({ candidateId: id, reason: "This run's claim was taken over." });
      else if ("kind" in done && done.kind === "full") {
        await db.execute(sql`update seo_topic_candidates set schedule_claimed_by = null, schedule_claimed_at = null, explanation = left(coalesce(explanation, '') || ${` ${capacityWaiting(done.full)}`}, 2400), updated_at = now()
          where id = ${id} and schedule_claimed_by = ${runId}`);
        skipped.push({ candidateId: id, reason: done.full.reason });
        last = done.full;
      } else if (!done.slot) {
        const reason = "No publication slot fits the publishing settings in the next 90 days; it stays valid for a later run.";
        // Phase 06: the topic says why it waits, with its ranking (released in the same statement).
        await db.execute(sql`update seo_topic_candidates set schedule_claimed_by = null, schedule_claimed_at = null, explanation = left(coalesce(explanation, '') || ${` Waiting: ${reason}`}, 2400), updated_at = now()
          where id = ${id} and schedule_claimed_by = ${runId}`);
        noSlot.push({ candidateId: id, reason });
      } else {
        scheduled.push({ candidateId: id, calendarId: done.calendarId, targetDate: done.targetDate, targetTime: done.targetTime, at: done.slot.toISOString() });
      }
    } catch (err) {
      // A database error's own words, not the failed statement and its parameters (Drizzle wraps it as the cause).
      const e = err as { message?: string; cause?: { message?: string } };
      const message = `Not scheduled: ${e.cause?.message ?? e.message ?? String(err)}`.slice(0, 300);
      // D-340: the failure is recorded with a back-off (the claim released in the same statement), so the next run
      // takes the next valid topic instead of failing on this one again; the topic keeps the reason.
      const [f] = await db
        .execute(sql`
          update seo_topic_candidates set schedule_claimed_by = null, schedule_claimed_at = null, schedule_failures = schedule_failures + 1, schedule_error = ${message},
            schedule_retry_at = ${now.toISOString()}::timestamptz + make_interval(mins => least(${SCHEDULE_RETRY_MAX_MINUTES}, ${SCHEDULE_RETRY_BASE_MINUTES} * power(2, schedule_failures)::int)), updated_at = now()
          where id = ${id} and schedule_claimed_by = ${runId} returning schedule_failures`)
        .then((x) => rowsOf<{ schedule_failures: number }>(x))
        .catch(async () => {
          await release(id).catch(() => {});
          return [];
        });
      log.warn("topic not scheduled; it is tried again after a back-off", { operation: "editorial_schedule", outcome: "failed", failures: f?.schedule_failures ?? null, err });
      noSlot.push({ candidateId: id, reason: message });
    }
  }
  log.info("topics scheduled", { operation: "editorial_schedule", outcome: `${scheduled.length} scheduled of ${ranked.length} ranked`, runId });
  // Phase 06 (G-CFG-2): one run starts at most five drafts at once (with "all valid topics" it may schedule many); the
  // rest are handed to the editorial tick, which writes them in its bounded rounds (one replica, 20 a round).
  const startNow = Math.max(0, MAX_SCHEDULED_PER_RUN - before);
  const now5 = scheduled.slice(0, startNow).map((x) => x.calendarId);
  const later = scheduled.slice(startNow).map((x) => x.calendarId);
  const drafting = [...(await draftScheduled(db, now5)), ...(await draftLater(db, later))];
  return { ranked: ranked.length, scheduled, skipped, noSlot, drafting, capacity: capacityPayload(last) };
}

/**
 * KAN-166 (D-387): a schedule run's capacity (capacity.ts, read only). `slots` also counts free publication slots
 * (candidates and the Calendar; a commit's slot search already refuses a topic with none).
 */
export async function runCapacity(
  db: Db,
  runId: string | null,
  ownerCap: number | typeof ALL_VALID_TOPICS,
  ranking: RankingSettings,
  now: Date,
  opts: { slots?: boolean; costPerArticleUsd?: number | null; editorial?: EditorialSettings } = {},
): Promise<Capacity> {
  const [{ getEditorialSettings }, pipeline] = await Promise.all([import("./settings"), import("./pipeline")]);
  const editorial = opts.editorial ?? (await getEditorialSettings());
  const costPerArticleUsd = opts.costPerArticleUsd !== undefined ? opts.costPerArticleUsd : await averageArticleCostUsd(db, now);
  const freeSlots = opts.slots ? await pipeline.freeSlotCount(editorial, new Date(now.getTime() + pipeline.MIN_LEAD_MS), CAPACITY_SLOT_WINDOW_DAYS, CAPACITY_SLOT_COUNT_MAX, db) : null;
  return capacityNow({ editorial, ranking, ownerCap, runId, costPerArticleUsd, freeSlots, tz: pipeline.editorialTimeZone(), now }, db);
}

/** What the agent and the run summary get: the effective cap, why, and every input. */
const capacityPayload = (c: Capacity) => ({ cap: c.cap, free: c.free, limitedBy: c.limitedBy, reason: c.reason, waiting: capacityWaiting(c), room: c.room, inputs: c.inputs });

/** Phase 06 (G-CFG-2): what the editorial tick writes in its next rounds instead of at once. */
export const DRAFTING_LATER_NOTE = "Writing waits for the editorial tick: this scheduling run already started five drafts.";

async function draftLater(db: Db, calendarIds: string[]): Promise<{ calendarId: string; started: boolean; error?: string }[]> {
  if (!calendarIds.length) return [];
  const [{ getEditorialSettings }, { shouldDraftNow }] = await Promise.all([import("./settings"), import("./pipeline")]);
  const settings = await getEditorialSettings();
  const rows = rowsOf<{ id: string; target_date: string | null; target_time: string | null; brief: Record<string, unknown> | null }>(
    await db.execute(sql`select id, target_date::text as target_date, target_time::text as target_time, brief from seo_editorial_calendar where id = any(${uuidArray(calendarIds)}::uuid[]) and post_id is null`),
  );
  // An item whose preparation time has not come keeps waiting for it (the tick writes it then); the others are written
  // in the tick's next rounds.
  const due = rows.filter((r) => shouldDraftNow({ targetDate: r.target_date, targetTime: r.target_time ? r.target_time.slice(0, 5) : null, brief: r.brief }, settings)).map((r) => r.id);
  if (due.length) {
    await db.execute(sql`
      update seo_editorial_calendar set brief = coalesce(brief, '{}'::jsonb) || '{"writingDeferred": true}'::jsonb, pipeline_note = ${DRAFTING_LATER_NOTE}
      where id = any(${uuidArray(due)}::uuid[]) and post_id is null`);
  }
  log.info("scheduled topics left to the editorial tick", { operation: "editorial_schedule", outcome: `${calendarIds.length} later` });
  return calendarIds.map((calendarId) => ({ calendarId, started: false, error: due.includes(calendarId) ? DRAFTING_LATER_NOTE : "Written at its preparation time." }));
}

/**
 * D-179 (the owner's note: when schedule_topic finishes, draft the scheduled topic): each entry just scheduled is
 * drafted at once, as picking a date does (draftIfScheduled: research → draft_topic_flow → add_images_to_draft_flow),
 * or at its preparation time when a lead is set, and held back while paused with "also stop writing and images". Since
 * D-197 there is no switch (D-196's person-added topics no longer need their own rule): research first is the only
 * drafting path. A draft that does not start never undoes the
 * scheduling.
 */
async function draftScheduled(db: Db, calendarIds: string[]): Promise<{ calendarId: string; started: boolean; error?: string }[]> {
  if (!calendarIds.length) return [];
  const [{ draftIfScheduled }, { automationActor }] = await Promise.all([import("../seo-agent/orchestrate"), import("./pipeline")]);
  const out: { calendarId: string; started: boolean; error?: string }[] = [];
  for (const calendarId of calendarIds) {
    try {
      const [item] = rowsOf<{ owner_id: string | null }>(await db.execute(sql`select owner_id from seo_editorial_calendar where id = ${calendarId}`));
      const r = await draftIfScheduled(calendarId, await automationActor(db, [item?.owner_id]));
      out.push({ calendarId, started: r !== null });
    } catch (err) {
      log.warn("scheduled topic not drafted", { operation: "editorial_schedule", calendarId, err });
      out.push({ calendarId, started: false, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
    }
  }
  log.info("scheduled topics drafted", { operation: "editorial_schedule", outcome: `${out.filter((x) => x.started).length} of ${out.length} started` });
  return out;
}
