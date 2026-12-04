import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import { recordEditorialOutcomeWindow } from "../metrics";
import { CallbackError } from "../seo-agent/callbacks";
import { addDays } from "../seo-intel/sqlutil";
import { FACTORS, type Factor } from "./ranking-policy";

/**
 * The SEO feedback loop (D-156). Every published editorial calendar article gets a `seo_topic_outcomes` row: what was
 * predicted when its topic was selected (the factor values and score frozen in the calendar brief, D-151) and what it
 * measured in Search Console and GA4 over three windows counted from the day after publication: days 1–7, days 1–28
 * and days 29–56. A window is recorded only when the synced data reaches its last day (Search Console, and GA4 when GA4
 * is connected); until then it stays empty. Nothing is estimated or filled with zeros.
 *
 * The outcomes train the topic model (editorial_feedback_flow in the SEO agent): a logistic model over the ranking
 * factors predicting "more Search Console clicks in the first 28 days than the median calendar article". A model is
 * activated only when it ranks held-out articles better than the owner's weights (D-151 scoring); topic ranking uses
 * it only when the owner switches "use the topic model" on.
 */
export const WINDOWS = [
  { key: "d7", label: "First 7 days", from: 1, to: 7 },
  { key: "d28", label: "First 28 days", from: 1, to: 28 },
  { key: "d56", label: "Days 29–56", from: 29, to: 56 },
] as const;
export type WindowKey = (typeof WINDOWS)[number]["key"];

export type OutcomeWindow = {
  start: string;
  end: string;
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
  /** GA4 (null when GA4 is not connected). */
  sessions: number | null;
  engagedSessions: number | null;
  keyEvents: number | null;
};

const day = (v: unknown) => new Date(String(v)).toISOString().slice(0, 10);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** The last day each source has synced (null: never synced). */
async function syncedThrough(db: Db): Promise<{ gsc: string | null; ga4: string | null }> {
  const [r] = rowsOf<{ gsc: string | null; ga4: string | null }>(
    await db.execute(sql`select (select max(date)::text from seo_gsc_daily_totals where search_type = 'web') as gsc, (select max(date)::text from seo_ga4_page_daily) as ga4`),
  );
  return { gsc: r?.gsc ? day(r.gsc) : null, ga4: r?.ga4 ? day(r.ga4) : null };
}

/** One article's Search Console and GA4 numbers over a window (every URL the article has had, from seo_url_map). */
async function measure(db: Db, postId: string, start: string, end: string, withGa4: boolean): Promise<OutcomeWindow> {
  const [g] = rowsOf<{ clicks: number | null; impressions: number | null; position: number | null }>(
    await db.execute(sql`
      select sum(clicks)::float8 as clicks, sum(impressions)::float8 as impressions,
        sum(position * impressions) filter (where position is not null) / nullif(sum(impressions) filter (where position is not null), 0) as position
      from seo_gsc_page_daily where search_type = 'web' and date between ${start} and ${end} and page in (select url from seo_url_map where article_id = ${postId})`),
  );
  const clicks = Number(g?.clicks ?? 0);
  const impressions = Number(g?.impressions ?? 0);
  let ga4: { sessions: number | null; engaged: number | null; key: number | null } = { sessions: null, engaged: null, key: null };
  if (withGa4) {
    const [a] = rowsOf<{ sessions: number | null; engaged: number | null; key: number | null }>(
      await db.execute(sql`
        select coalesce(sum(sessions), 0)::float8 as sessions, coalesce(sum(engaged_sessions), 0)::float8 as engaged, coalesce(sum(key_events), 0)::float8 as key
        from seo_ga4_page_daily where date between ${start} and ${end} and landing_page in (select url from seo_url_map where article_id = ${postId})`),
    );
    ga4 = { sessions: num(a?.sessions), engaged: num(a?.engaged), key: num(a?.key) };
  }
  const position = num(g?.position);
  return { start, end, clicks, impressions, ctr: impressions ? Math.round((clicks / impressions) * 10000) / 10000 : null, position: position === null ? null : Math.round(position * 10) / 10, sessions: ga4.sessions, engagedSessions: ga4.engaged, keyEvents: ga4.key };
}

/**
 * Daily (the SEO "outcomes" job) and at the start of every editorial_feedback_flow run: add a row for every newly
 * published calendar article and record each window whose last day the synced data has reached.
 */
export async function captureTopicOutcomes(now = new Date(), db?: Db): Promise<{ tracked: number; added: number; measured: number }> {
  db ??= await getDb();
  const added = rowsOf<{ calendar_id: string }>(
    await db.execute(sql`
      insert into seo_topic_outcomes (calendar_id, candidate_id, post_id, published_at, category, source, source_kinds, factors, predicted, method)
      select c.id,
        case when (c.brief->'topic'->>'candidateId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (c.brief->'topic'->>'candidateId')::uuid end,
        p.id, p.published_at, coalesce(p.category, c.category), nullif(c.brief->>'source', ''),
        coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(c.brief->'topic'->'sourceKinds') = 'array' then c.brief->'topic'->'sourceKinds' else '[]'::jsonb end)), '{}'::text[]),
        case when jsonb_typeof(c.brief->'topic'->'factors') = 'object' then c.brief->'topic'->'factors' end,
        case when jsonb_typeof(c.brief->'topic'->'score') = 'number' then (c.brief->'topic'->>'score')::float8 end,
        nullif(c.brief->'topic'->>'method', '')
      from seo_editorial_calendar c join post p on p.id = c.post_id and p.deleted_at is null
      where c.status <> 'dropped' and p.status = 'published' and p.published_at is not null and p.published_at <= ${now.toISOString()}::timestamptz
      on conflict (calendar_id) do nothing
      returning calendar_id`),
  ).length;
  const through = await syncedThrough(db);
  const open = rowsOf<{ calendar_id: string; post_id: string; published_at: string; d7: unknown; d28: unknown; d56: unknown }>(
    await db.execute(sql`select calendar_id, post_id, published_at, d7, d28, d56 from seo_topic_outcomes where d7 is null or d28 is null or d56 is null order by published_at`),
  );
  const [tracked] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_topic_outcomes`));
  let measured = 0;
  if (through.gsc) {
    for (const r of open) {
      const first = addDays(day(r.published_at), 1);
      for (const w of WINDOWS) {
        if (r[w.key]) continue;
        const start = addDays(first, w.from - 1);
        const end = addDays(first, w.to - 1);
        // Recorded only once every connected source has synced the window's last day.
        if (end > through.gsc || (through.ga4 && end > through.ga4)) continue;
        const m = await measure(db, r.post_id, start, end, Boolean(through.ga4));
        await db.execute(sql`update seo_topic_outcomes set ${sql.raw(w.key)} = ${JSON.stringify(m)}::jsonb, updated_at = now() where calendar_id = ${r.calendar_id}`);
        recordEditorialOutcomeWindow(w.key);
        measured++;
      }
    }
  }
  if (added || measured) log.info("topic outcomes captured", { operation: "editorial_feedback", outcome: `${added} added, ${measured} windows measured` });
  return { tracked: Number(tracked?.n ?? 0), added, measured };
}

// --- Results (the calendar's Results view) ----------------------------------------------------------------------------

export type OutcomeRow = {
  calendarId: string;
  title: string;
  path: string | null;
  publishedAt: string;
  category: string | null;
  source: string | null;
  sourceKinds: string[];
  predicted: number | null;
  method: string | null;
  d7: OutcomeWindow | null;
  d28: OutcomeWindow | null;
  d56: OutcomeWindow | null;
};

export type Group = { key: string; articles: number; measured: number; clicks28: number | null; impressions28: number | null; position28: number | null; predicted: number | null };

export type TopicModelRow = { version: number; active: boolean; nSamples: number; metrics: Record<string, number | null>; note: string | null; createdAt: string };

export type FeedbackSummary = {
  rows: OutcomeRow[];
  bySource: Group[];
  byCategory: Group[];
  /** Spearman rank correlation of the predicted score and the 28-day clicks, over articles with both. */
  agreement: { rho: number | null; n: number };
  syncedThrough: { gsc: string | null; ga4: string | null };
  models: TopicModelRow[];
};

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (v: number | null, d = 1) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

function ranks(xs: number[]): number[] {
  const order = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    for (let k = i; k <= j; k++) r[order[k]![1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

/** Spearman's rho (Pearson on ranks, ties averaged); null with fewer than three pairs or no variation. */
export function spearman(a: number[], b: number[]): number | null {
  if (a.length !== b.length || a.length < 3) return null;
  const ra = ranks(a);
  const rb = ranks(b);
  const ma = mean(ra)!;
  const mb = mean(rb)!;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < ra.length; i++) {
    num += (ra[i]! - ma) * (rb[i]! - mb);
    da += (ra[i]! - ma) ** 2;
    db += (rb[i]! - mb) ** 2;
  }
  return da && db ? Math.round((num / Math.sqrt(da * db)) * 1000) / 1000 : null;
}

function group(rows: OutcomeRow[], keysOf: (r: OutcomeRow) => string[]): Group[] {
  const by = new Map<string, OutcomeRow[]>();
  for (const r of rows) for (const k of keysOf(r)) by.set(k, [...(by.get(k) ?? []), r]);
  return [...by.entries()]
    .map(([key, rs]) => {
      const m = rs.filter((r) => r.d28);
      const pos = m.map((r) => r.d28!.position).filter((p): p is number => p !== null);
      const pred = rs.map((r) => r.predicted).filter((p): p is number => p !== null);
      return { key, articles: rs.length, measured: m.length, clicks28: round(mean(m.map((r) => r.d28!.clicks))), impressions28: round(mean(m.map((r) => r.d28!.impressions)), 0), position28: round(mean(pos)), predicted: round(mean(pred), 3) };
    })
    .sort((a, b) => b.articles - a.articles || a.key.localeCompare(b.key));
}

export async function feedbackSummary(db?: Db): Promise<FeedbackSummary> {
  db ??= await getDb();
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select o.*, c.title, case when p.id is not null then '/' || p.collection || '/' || p.slug end as path
      from seo_topic_outcomes o join seo_editorial_calendar c on c.id = o.calendar_id left join post p on p.id = o.post_id and p.deleted_at is null
      order by o.published_at desc limit 500`),
  ).map(
    (r): OutcomeRow => ({
      calendarId: String(r.calendar_id),
      title: String(r.title),
      path: (r.path as string | null) ?? null,
      publishedAt: new Date(String(r.published_at)).toISOString(),
      category: (r.category as string | null) ?? null,
      source: (r.source as string | null) ?? null,
      sourceKinds: Array.isArray(r.source_kinds) ? (r.source_kinds as string[]) : typeof r.source_kinds === "string" ? r.source_kinds.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : [],
      predicted: num(r.predicted),
      method: (r.method as string | null) ?? null,
      d7: (r.d7 as OutcomeWindow | null) ?? null,
      d28: (r.d28 as OutcomeWindow | null) ?? null,
      d56: (r.d56 as OutcomeWindow | null) ?? null,
    }),
  );
  const pairs = rows.filter((r) => r.predicted !== null && r.d28);
  const models = rowsOf<{ version: number; active: boolean; n_samples: number; metrics: Record<string, number | null>; note: string | null; created_at: string }>(
    await db.execute(sql`select version, active, n_samples, metrics, note, created_at from seo_topic_models order by version desc limit 20`),
  ).map((m) => ({ version: Number(m.version), active: Boolean(m.active), nSamples: Number(m.n_samples), metrics: m.metrics ?? {}, note: m.note, createdAt: new Date(String(m.created_at)).toISOString() }));
  return {
    rows,
    // A topic found in several places counts under each source; a calendar entry not from discovery under its own source.
    bySource: group(rows, (r) => (r.sourceKinds.length ? r.sourceKinds : [r.source ?? "unknown"])),
    byCategory: group(rows, (r) => [r.category ?? "none"]),
    agreement: { rho: spearman(pairs.map((r) => r.predicted!), pairs.map((r) => r.d28!.clicks)), n: pairs.length },
    syncedThrough: await syncedThrough(db),
    models,
  };
}

// --- Callbacks for editorial_feedback_flow (src/lib/seo-agent/internal-server.ts) -----------------------------------

const runBody = z.object({ runId: z.string().min(1).max(200) });

/**
 * POST /editorial/feedback/training: capture outcomes now, then return the training rows (articles with frozen factors
 * and a 28-day window), oldest first, with the owner's current weights for the baseline the model must beat.
 */
export async function feedbackTrainingCallback(raw: unknown) {
  const r = runBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError("Invalid request: runId is required.", 400, "invalid");
  const db = await getDb();
  const capture = await captureTopicOutcomes(new Date(), db);
  const { getRankingSettings } = await import("./ranking");
  const settings = await getRankingSettings();
  const rows = rowsOf<{ calendar_id: string; published_at: string; factors: { values?: Record<string, unknown> } | Record<string, unknown> | null; predicted: number | null; d28: OutcomeWindow }>(
    await db.execute(sql`select calendar_id, published_at, factors, predicted, d28 from seo_topic_outcomes where d28 is not null and factors is not null order by published_at, calendar_id`),
  ).map((o) => {
    const f = (o.factors && "values" in o.factors && typeof o.factors.values === "object" ? o.factors.values : o.factors) as Record<string, unknown>;
    return {
      calendarId: o.calendar_id,
      publishedAt: new Date(String(o.published_at)).toISOString(),
      factors: Object.fromEntries(FACTORS.map((k) => [k, typeof f?.[k] === "number" && Number.isFinite(f[k]) ? (f[k] as number) : null])) as Record<Factor, number | null>,
      predicted: num(o.predicted),
      clicks28: Number(o.d28.clicks ?? 0),
      impressions28: Number(o.d28.impressions ?? 0),
    };
  });
  return { ...capture, factors: FACTORS, weights: settings.weights, rows };
}

const factorRecord = z.partialRecord(z.enum(FACTORS), z.number().finite());
const modelBody = z.object({
  runId: z.string().min(1).max(200),
  passed: z.boolean(),
  coefficients: factorRecord,
  intercept: z.number().finite(),
  means: factorRecord,
  metrics: z.record(z.string().max(60), z.number().finite().nullable()),
  nSamples: z.number().int().min(0),
  note: z.string().max(1000),
});

/**
 * POST /editorial/feedback/model: store a trained topic model. It becomes the active one only when it passed the
 * evaluation (its held-out ranking beat the owner's weights with the confidence interval above zero). A retrain that
 * did not pass deactivates the current model too, so topics fall back to the weights at once (as seo_ml does).
 */
export async function feedbackModelCallback(raw: unknown) {
  const r = modelBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = r.data;
  if (b.passed && !((b.metrics.ci_low ?? -1) > 0)) throw new CallbackError("A model passes only when the lower end of its confidence interval is above zero.", 400, "invalid");
  const db = await getDb();
  const [prev] = rowsOf<{ version: number }>(await db.execute(sql`select version from seo_topic_models where active limit 1`));
  await db.execute(sql`update seo_topic_models set active = false where active`);
  const [row] = rowsOf<{ version: number }>(
    await db.execute(sql`
      insert into seo_topic_models (version, coefficients, intercept, means, metrics, n_samples, active, note)
      values ((select coalesce(max(version), 0) + 1 from seo_topic_models), ${JSON.stringify(b.coefficients)}::jsonb, ${b.intercept}, ${JSON.stringify(b.means)}::jsonb, ${JSON.stringify({ ...b.metrics })}::jsonb, ${b.nSamples}, ${b.passed}, ${b.note})
      returning version`),
  );
  const version = Number(row!.version);
  await audit({ id: null, label: "editorial_feedback_flow" }, b.passed ? "editorial.topic_model.activated" : "editorial.topic_model.stored", `v${version}`, { runId: b.runId, passed: b.passed, previous: prev ? Number(prev.version) : null, metrics: b.metrics });
  log.info("topic model stored", { operation: "editorial_feedback", outcome: b.passed ? `v${version} active` : `v${version} inactive` });
  return { version, active: b.passed, previous: prev ? Number(prev.version) : null };
}
