import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../../log";
import { loadArticles } from "../data";
import { storeCandidate } from "../recommendations";
import type { Candidate } from "../rules";
import type { SeoSettings } from "../settings";
import { addDays } from "../sqlutil";
import { siteOrigin } from "../urls";
import { ALGORITHM_CHANGES, type AlgorithmChange } from "./algorithm-changes";
import { ATTENTION_METHOD, canonicalPath, daysIn, detectAttention, normPath, pathOfPage, suggestionsOf, windowsFor, YEAR, type DetectInput, type DetectResult, type Finding, type Window } from "./detect";
import { getAttentionSettings, type AttentionSettings } from "./settings";

/**
 * KAN-222 (D-427): the attention scan's reads and writes. It reads Search Console (page and query rows by market and
 * device), the days that were synced, Google Analytics organic sessions, DataForSEO's tracked ranks (only rows already
 * stored: nothing is bought here) and the redirects; detect.ts decides. A finding becomes at most one pending
 * suggestion in the review queue (storeCandidate: a suggestion a person already reviewed is left exactly as it is, so
 * a dismissed issue is not raised again) and is attached to the article's existing Calendar item. Nothing here edits a
 * post, makes a draft, changes a Calendar item or publishes anything.
 */

export type ScanOutcome = { result: DetectResult; settings: AttentionSettings; redirects: Map<string, string> };

/** Old path → new path from Admin → Redirects and the site folder's config/redirects.json (no 410s, no other sites). */
export async function loadRedirects(db: Db): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const { fileRules } = await import("../../redirect-manager");
    for (const r of fileRules()) if (!r.gone && r.to && r.to.startsWith("/") && !/[:*(]/.test(r.from)) out.set(normPath(r.from), normPath(r.to));
  } catch (err) {
    log.warn("attention: site redirect rules unreadable", { err });
  }
  for (const r of rowsOf<{ from_path: string; to_path: string }>(await db.execute(sql`select from_path, to_path from redirect where not gone and to_path like '/%'`))) out.set(normPath(r.from_path), normPath(r.to_path));
  return out;
}

const num = (v: unknown) => Number(v ?? 0);
const posOf = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Everything detectAttention reads, for the windows the thresholds give. */
export async function loadAttentionInput(db: Db, s: AttentionSettings, opts: { changes?: AlgorithmChange[] } = {}): Promise<DetectInput> {
  const t = s.thresholds;
  const origin = siteOrigin();
  const base = { origin: `${origin.protocol}//${origin.host}`, algorithmChanges: opts.changes ?? ALGORITHM_CHANGES.changes, thresholds: t };
  const [latest] = rowsOf<{ d: string | null }>(await db.execute(sql`select max(date)::text as d from seo_gsc_daily_totals where search_type = 'web'`));
  const asOf = latest?.d ?? null;
  const articles = await loadArticles(db);
  const articleMap = new Map(articles.map((a) => [normPath(a.path), { id: a.id, title: a.title }]));
  const redirects = await loadRedirects(db);
  if (!asOf) return { ...base, asOf, pageRows: [], queryRows: [], syncedDays: new Set(), redirects, articles: articleMap };
  const ws = windowsFor(asOf, t);
  const span: Window = { start: ws[0]!.start, end: asOf };
  const ySpan: Window = { start: addDays(span.start, -YEAR), end: addDays(span.end, -YEAR) };
  const page = (w: Window) => sql`
    select date::text as date, page, country, device, clicks::float8 as clicks, impressions::float8 as impressions, position
    from seo_gsc_page_daily where search_type = 'web' and date between ${w.start} and ${w.end}`;
  const [cur, year, queries, synced, ga4, serp] = await Promise.all([
    db.execute(page(span)),
    db.execute(page(ySpan)),
    db.execute(sql`
      select date::text as date, page, query, country, device, clicks::float8 as clicks, impressions::float8 as impressions, position
      from seo_gsc_query_daily q where search_type = 'web' and date between ${span.start} and ${span.end}
        and not exists (select 1 from seo_keyword_ignores i where i.query = q.query)`),
    db.execute(sql`select date::text as d from seo_gsc_daily_totals where search_type = 'web' and (date between ${span.start} and ${span.end} or date between ${ySpan.start} and ${ySpan.end})`),
    db.execute(sql`
      select date::text as date, landing_page as path, sum(sessions)::float8 as sessions, sum(engaged_sessions)::float8 as engaged
      from seo_ga4_page_daily where channel_group = 'Organic Search' and date between ${span.start} and ${span.end} group by 1, 2`),
    db.execute(sql`select query, checked_on::text as date, device, position from seo_serp_ranks where checked_on between ${span.start} and ${span.end}`),
  ]);
  const toRow = (r: Record<string, unknown>) => ({ date: String(r.date), page: String(r.page), query: r.query === undefined ? null : String(r.query), country: String(r.country), device: String(r.device), clicks: num(r.clicks), impressions: num(r.impressions), position: posOf(r.position) });
  return {
    ...base,
    asOf,
    pageRows: [...rowsOf<Record<string, unknown>>(cur), ...rowsOf<Record<string, unknown>>(year)].map(toRow),
    queryRows: rowsOf<Record<string, unknown>>(queries).map(toRow),
    syncedDays: new Set(rowsOf<{ d: string }>(synced).map((r) => r.d)),
    redirects,
    articles: articleMap,
    ga4: rowsOf<Record<string, unknown>>(ga4).map((r) => ({ date: String(r.date), path: pathOfPage(String(r.path)), sessions: num(r.sessions), engagedSessions: num(r.engaged) })),
    serp: rowsOf<Record<string, unknown>>(serp).map((r) => ({ query: String(r.query), date: String(r.date), device: String(r.device), position: posOf(r.position) })),
  };
}

/** Load and decide, writing nothing. */
export async function scanAttention(db: Db, opts: { settings?: AttentionSettings; changes?: AlgorithmChange[] } = {}): Promise<ScanOutcome> {
  const settings = opts.settings ?? (await getAttentionSettings(db));
  const input = await loadAttentionInput(db, settings, { changes: opts.changes });
  return { result: detectAttention(input), settings, redirects: input.redirects };
}

export const methodLabel = (s: AttentionSettings) => `${ATTENTION_METHOD}, thresholds ${s.thresholdVersion}`;

/**
 * Pages the scan reached a verdict on (anything but "insufficient data"). The recommendations job leaves out the decay
 * rule's suggestion for these pages, so an ingestion gap, a seasonal change or a URL migration is not flagged by the
 * older 28-day rule either, and a sustained loss is one suggestion.
 */
export function decidedPages(o: ScanOutcome): Set<string> {
  return new Set(o.result.evaluations.filter((e) => e.verdict !== "insufficient_data").map((e) => e.path));
}

export function supersededByAttention(c: Candidate, decided: Set<string>, redirects: Map<string, string>): boolean {
  return c.category === "content_decay" && !!c.url && decided.has(canonicalPath(pathOfPage(c.url), redirects).path);
}

export type PersistResult = { scanId: string; paused: boolean; created: number; refreshed: number; reviewed: number; issues: number; resolved: number; findings: Record<string, number>; verdicts: Record<string, number> };

/**
 * Records the scan and its issues. Unless paused, each sustained loss and overlap becomes (or refreshes) its one pending
 * suggestion; one a person reviewed is left as it is. Issues not seen again are marked resolved (not while Search
 * Console has a gap: no finding is not the same as resolved). Nothing else is written.
 */
export async function persistAttention(db: Db, o: ScanOutcome, seo: SeoSettings, opts: { now?: Date; trigger?: string; actor?: string | null } = {}): Promise<PersistResult> {
  const now = opts.now ?? new Date();
  const { result, settings } = o;
  const verdicts: Record<string, number> = {};
  for (const e of result.evaluations) verdicts[e.verdict] = (verdicts[e.verdict] ?? 0) + 1;
  const findings: Record<string, number> = {};
  for (const f of result.findings) findings[f.kind] = (findings[f.kind] ?? 0) + 1;
  const summary = { verdicts, findings, missingDays: result.missingDays, yearEarlierAvailable: result.yearEarlierAvailable, windows: result.windows, note: result.note };
  const evaluations = result.evaluations.slice(0, 300).map((e) => ({ path: e.path, articleId: e.articleId, verdict: e.verdict, drop: e.drop, adjustedDrop: e.adjustedDrop, lostClicks: e.lostClicks, confidence: e.confidence, score: e.score, mergedFrom: e.mergedFrom, reasons: e.reasons }));
  const [scan] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_attention_scan (as_of, trigger, actor, paused, method_version, threshold_version, thresholds, summary, evaluations, started_at, finished_at)
      values (${result.asOf}, ${opts.trigger ?? "manual"}, ${opts.actor ?? null}, ${settings.paused}, ${ATTENTION_METHOD}, ${settings.thresholdVersion}, ${JSON.stringify(settings.thresholds)}::jsonb,
        ${JSON.stringify(summary)}::jsonb, ${JSON.stringify(evaluations)}::jsonb, ${now.toISOString()}, ${now.toISOString()})
      returning id`),
  );
  const scanId = scan!.id;
  const out: PersistResult = { scanId, paused: settings.paused, created: 0, refreshed: 0, reviewed: 0, issues: 0, resolved: 0, findings, verdicts };
  const recIds = new Map<string, string>();
  if (!settings.paused) {
    const analysisDate = result.asOf ?? now.toISOString().slice(0, 10);
    for (const c of suggestionsOf(result, settings.thresholds, methodLabel(settings))) {
      const r = await storeCandidate(db, c, seo, analysisDate);
      recIds.set(c.fingerprint, r.id);
      out[r.status]++;
    }
  }
  for (const f of result.findings) {
    await upsertIssue(db, f, scanId, recIds.get(f.issueKey) ?? null, now);
    out.issues++;
  }
  if (!result.note && result.asOf) {
    const seen = result.findings.map((f) => f.issueKey);
    const resolved = rowsOf<{ issue_key: string }>(
      await db.execute(sql`
        update seo_attention_issue set state = 'resolved', resolved_at = ${now.toISOString()}
        where state = 'open' and not (issue_key = any(${`{${seen.join(",")}}`}::text[])) returning issue_key`),
    );
    out.resolved = resolved.length;
  }
  log.info("attention scan", { operation: "seo_attention_scan", scanId, asOf: result.asOf, paused: settings.paused, created: out.created, refreshed: out.refreshed, reviewed: out.reviewed, issues: out.issues, resolved: out.resolved });
  return out;
}

async function calendarItemFor(db: Db, articleId: string | null): Promise<string | null> {
  if (!articleId) return null;
  const [r] = rowsOf<{ id: string }>(await db.execute(sql`select id::text from seo_editorial_calendar where post_id = ${articleId} and status <> 'dropped' order by created_at desc limit 1`));
  return r?.id ?? null;
}

async function upsertIssue(db: Db, f: Finding, scanId: string, recommendationId: string | null, now: Date) {
  const calendarId = await calendarItemFor(db, f.articleId);
  const baseline = { ...f.baseline, ...(f.pages ? { pages: f.pages } : {}) };
  await db.execute(sql`
    insert into seo_attention_issue (issue_key, kind, page, article_id, query, state, score, confidence, baseline, affected_queries, reasons, annotations, recommendation_id, calendar_id, last_scan_id, first_seen_at, last_seen_at)
    values (${f.issueKey}, ${f.kind}, ${f.page}, ${f.articleId}, ${f.query}, 'open', ${f.score}, ${f.confidence}, ${JSON.stringify(baseline)}::jsonb, ${JSON.stringify(f.affectedQueries)}::jsonb,
      ${JSON.stringify(f.reasons)}::jsonb, ${JSON.stringify(f.annotations)}::jsonb, ${recommendationId}, ${calendarId}, ${scanId}, ${now.toISOString()}, ${now.toISOString()})
    on conflict (issue_key) do update set page = excluded.page, article_id = coalesce(excluded.article_id, seo_attention_issue.article_id), state = 'open', resolved_at = null,
      score = excluded.score, confidence = excluded.confidence, baseline = excluded.baseline, affected_queries = excluded.affected_queries, reasons = excluded.reasons,
      annotations = excluded.annotations, recommendation_id = coalesce(seo_attention_issue.recommendation_id, excluded.recommendation_id),
      calendar_id = coalesce(seo_attention_issue.calendar_id, excluded.calendar_id), last_scan_id = excluded.last_scan_id,
      seen_count = seo_attention_issue.seen_count + 1, last_seen_at = excluded.last_seen_at`);
}

/** A whole scan: detect, then record (suggestions only when not paused). */
export async function runAttentionScan(db: Db, seo: SeoSettings, opts: { now?: Date; trigger?: string; actor?: string | null; changes?: AlgorithmChange[] } = {}): Promise<PersistResult & { outcome: ScanOutcome }> {
  const outcome = await scanAttention(db, { changes: opts.changes });
  return { ...(await persistAttention(db, outcome, seo, opts)), outcome };
}

// --- Accepted refreshes: windows before and after, as an observation -------------------------------------------------------

export const OBSERVATION_NOTE =
  "Observation, not a measure of the refresh's effect: search demand, competitors and search engine updates move these figures too. The windows are shown side by side; no cause is claimed.";

type WindowFigures = { start: string; end: string; clicks: number; impressions: number; ctr: number | null; position: number | null; missingDays: string[] };

/** Search Console figures for a canonical page (and every URL that redirects to it) over one window. */
export async function canonicalWindow(db: Db, page: string, w: Window, redirects?: Map<string, string>): Promise<WindowFigures> {
  const map = redirects ?? (await loadRedirects(db));
  const target = canonicalPath(pathOfPage(page), map).path;
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select page, sum(clicks)::float8 as clicks, sum(impressions)::float8 as impressions,
        sum(position * impressions) filter (where position is not null) as pos_w, sum(impressions) filter (where position is not null)::float8 as pos_i
      from seo_gsc_page_daily where search_type = 'web' and date between ${w.start} and ${w.end} group by page`),
  );
  let clicks = 0;
  let impressions = 0;
  let posW = 0;
  let posI = 0;
  for (const r of rows) {
    if (canonicalPath(pathOfPage(String(r.page)), map).path !== target) continue;
    clicks += num(r.clicks);
    impressions += num(r.impressions);
    posW += num(r.pos_w);
    posI += num(r.pos_i);
  }
  const synced = new Set(rowsOf<{ d: string }>(await db.execute(sql`select date::text as d from seo_gsc_daily_totals where search_type = 'web' and date between ${w.start} and ${w.end}`)).map((r) => r.d));
  return { ...w, clicks, impressions, ctr: impressions ? clicks / impressions : null, position: posI ? posW / posI : null, missingDays: daysIn(w).filter((d) => !synced.has(d)) };
}

/**
 * An admin accepted (approved) a suggestion from the scan: record the windows before it, as the scan measured them,
 * once. Called from updateRecommendation; a suggestion that is not the scan's is ignored.
 */
export async function recordAcceptedRefresh(db: Db, recommendationId: string, by: string, now = new Date()): Promise<boolean> {
  const [issue] = rowsOf<{ issue_key: string; kind: string; baseline: Record<string, unknown>; affected_queries: unknown[]; accepted_at: string | null }>(
    await db.execute(sql`select issue_key, kind, baseline, affected_queries, accepted_at from seo_attention_issue where recommendation_id = ${recommendationId} limit 1`),
  );
  if (!issue || issue.accepted_at) return false;
  const b = issue.baseline ?? {};
  const before = { recordedAt: now.toISOString(), windows: b.windows ?? (b.window ? [b.window] : []), affectedQueries: issue.affected_queries ?? [], note: OBSERVATION_NOTE };
  await db.execute(sql`update seo_attention_issue set accepted_at = ${now.toISOString()}, accepted_by = ${by}, before_window = ${JSON.stringify(before)}::jsonb where issue_key = ${issue.issue_key}`);
  return true;
}

/**
 * Daily (the outcomes job): for an accepted refresh that was marked implemented, measure the window of the same length
 * starting the day after, once Search Console covers all of it. Stored next to the window before, as an observation.
 */
export async function captureAttentionOutcomes(db: Db, now = new Date()): Promise<number> {
  const due = rowsOf<{ issue_key: string; page: string; implemented_at: string; thresholds: Record<string, unknown> | null }>(
    await db.execute(sql`
      select i.issue_key, i.page, r.implemented_at::text as implemented_at, s.thresholds
      from seo_attention_issue i join seo_recommendations r on r.id = i.recommendation_id left join seo_attention_scan s on s.id = i.last_scan_id
      where i.accepted_at is not null and i.after_window is null and r.implementation_status = 'implemented' and r.implemented_at is not null`),
  );
  if (!due.length) return 0;
  const [latest] = rowsOf<{ d: string | null }>(await db.execute(sql`select max(date)::text as d from seo_gsc_daily_totals where search_type = 'web'`));
  if (!latest?.d) return 0;
  const redirects = await loadRedirects(db);
  let n = 0;
  for (const r of due) {
    const days = Number(r.thresholds?.windowDays ?? 28) || 28;
    const start = addDays(new Date(r.implemented_at).toISOString().slice(0, 10), 1);
    const w = { start, end: addDays(start, days - 1) };
    if (w.end > latest.d) continue;
    const after = { ...(await canonicalWindow(db, r.page, w, redirects)), measuredAt: now.toISOString(), note: OBSERVATION_NOTE };
    await db.execute(sql`update seo_attention_issue set after_window = ${JSON.stringify(after)}::jsonb where issue_key = ${r.issue_key}`);
    n++;
  }
  return n;
}

// --- Admin view ---------------------------------------------------------------------------------------------------------------

export type AttentionIssueView = {
  issueKey: string;
  kind: string;
  page: string;
  path: string;
  articleId: string | null;
  articleTitle: string | null;
  query: string | null;
  state: string;
  score: number;
  confidence: string;
  reasons: string[];
  annotations: { name: string; start: string; end: string; source: string; note: string }[];
  affectedQueries: { query: string; baselineClicks: number; latestClicks: number }[];
  seenCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  recommendationId: string | null;
  reviewStatus: string | null;
  implementationStatus: string | null;
  calendarId: string | null;
  calendarTitle: string | null;
  acceptedAt: string | null;
  beforeWindow: Record<string, unknown> | null;
  afterWindow: Record<string, unknown> | null;
};

export async function attentionOverview(db: Db, limit = 30) {
  const settings = await getAttentionSettings(db);
  const [scan] = rowsOf<Record<string, unknown>>(await db.execute(sql`select id::text, as_of::text, trigger, actor, paused, method_version, threshold_version, summary, finished_at from seo_attention_scan order by started_at desc limit 1`));
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select i.*, p.title as article_title, r.review_status, r.implementation_status, c.title as calendar_title
      from seo_attention_issue i left join post p on p.id = i.article_id left join seo_recommendations r on r.id = i.recommendation_id
        left join seo_editorial_calendar c on c.id = i.calendar_id and c.status <> 'dropped'
      order by (i.state = 'open') desc, (i.accepted_at is not null) desc, i.score desc, i.last_seen_at desc limit ${limit}`),
  );
  const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
  const issues: AttentionIssueView[] = rows.map((r) => ({
    issueKey: String(r.issue_key),
    kind: String(r.kind),
    page: String(r.page),
    path: pathOfPage(String(r.page)),
    articleId: (r.article_id as string | null) ?? null,
    articleTitle: (r.article_title as string | null) ?? null,
    query: (r.query as string | null) ?? null,
    state: String(r.state),
    score: Number(r.score),
    confidence: String(r.confidence),
    reasons: (r.reasons as string[]) ?? [],
    annotations: (r.annotations as AttentionIssueView["annotations"]) ?? [],
    affectedQueries: (r.affected_queries as AttentionIssueView["affectedQueries"]) ?? [],
    seenCount: Number(r.seen_count),
    firstSeenAt: iso(r.first_seen_at)!,
    lastSeenAt: iso(r.last_seen_at)!,
    recommendationId: (r.recommendation_id as string | null) ?? null,
    reviewStatus: (r.review_status as string | null) ?? null,
    implementationStatus: (r.implementation_status as string | null) ?? null,
    calendarId: (r.calendar_id as string | null) ?? null,
    calendarTitle: (r.calendar_title as string | null) ?? null,
    acceptedAt: iso(r.accepted_at),
    beforeWindow: (r.before_window as Record<string, unknown> | null) ?? null,
    afterWindow: (r.after_window as Record<string, unknown> | null) ?? null,
  }));
  return {
    settings,
    changes: ALGORITHM_CHANGES.changes.length,
    lastScan: scan
      ? { id: String(scan.id), asOf: (scan.as_of as string | null) ?? null, trigger: String(scan.trigger), actor: (scan.actor as string | null) ?? null, paused: Boolean(scan.paused), methodVersion: String(scan.method_version), thresholdVersion: String(scan.threshold_version), summary: scan.summary as Record<string, unknown>, finishedAt: iso(scan.finished_at) }
      : null,
    issues,
  };
}
