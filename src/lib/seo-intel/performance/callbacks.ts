import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../../audit";
import { log } from "../../log";
import { CallbackError } from "../../seo-agent/callbacks";
import { storeCandidate } from "../recommendations";
import { fingerprint, type Candidate, type Category } from "../rules";
import { clamp01, logNorm } from "../scoring";
import { getSeoSettings } from "../settings";
import { siteOrigin } from "../urls";
import { dataFreshness } from "./freshness";
import { WINDOW_DAYS, windowData, type WindowDays } from "./metrics";
import { strategyData } from "./strategy";

/**
 * The SEO agent's callbacks for the two performance intelligence flows (D-182, docs/seo/PERFORMANCE_INTELLIGENCE.md):
 *
 *   POST /performance/audit/data     content_performance_audit_flow: per-article metrics for one window and the one
 *                                    before, signals, site totals and distribution, and each source's freshness
 *   POST /performance/audit          store its report, per-article results and recommendations
 *   POST /performance/strategy/data  seo_strategist_flow: the numbered facts (strategy.ts) and freshness
 *   POST /performance/strategy       store its report and recommendations
 *
 * Recommendation-only. The store callbacks write seo_performance_reports, seo_performance_articles and pending
 * seo_recommendations (origin 'crew') with their evidence, and nothing else: no post, no metadata, no canonical URL,
 * no date, no schedule, no draft. A recommendation a person already reviewed is left as it is (storeCandidate), and a
 * crew recommendation feeds a draft only after a person approves it (drafts.ts). Calling either store twice for one
 * run replaces that run's report (a retried callback is not a second report).
 */
export const REC_KINDS = ["new_topic", "refresh", "metadata", "content_expansion", "internal_linking", "cannibalization", "intent_alignment"] as const;
export type RecKind = (typeof REC_KINDS)[number];

/** The existing recommendation category each kind is filed under (and so the draft work it may become once approved). */
export const CATEGORY_OF: Record<RecKind, Category> = {
  new_topic: "content_gap",
  refresh: "content_decay",
  metadata: "low_ctr",
  content_expansion: "striking_distance",
  internal_linking: "internal_links",
  cannibalization: "cannibalization",
  intent_alignment: "content_update",
};

const FLOW_OF = { content_performance: "content_performance_audit_flow", seo_strategy: "seo_strategist_flow" } as const;
export const PROMPT_VERSION = { content_performance: "performance-audit-v1", seo_strategy: "seo-strategy-v1" } as const;

const basis = z.enum(["actual", "estimate", "missing"]);
const evidence = z.object({
  metric: z.string().trim().min(1).max(160),
  period: z.string().trim().max(60),
  value: z.number().finite().nullable(),
  valueText: z.string().max(300).optional(),
  source: z.enum(["gsc", "ga4", "cms", "rule", "model", "dataforseo"]),
  basis,
  detail: z.record(z.string(), z.unknown()).optional(),
});
const recommendation = z.object({
  kind: z.enum(REC_KINDS),
  articleId: z.string().uuid().nullable(),
  query: z.string().trim().max(300).nullable().optional(),
  title: z.string().trim().max(200).optional(),
  problem: z.string().trim().min(10).max(1500),
  action: z.string().trim().min(10).max(1500),
  rationale: z.string().trim().max(2000).optional(),
  expectedImpact: z.string().trim().max(600).optional(),
  priority: z.enum(["high", "medium", "low"]),
  evidence: z.array(evidence).min(1).max(40),
});
const json = z.record(z.string(), z.unknown());
const reportBase = {
  runId: z.string().trim().min(1).max(200),
  status: z.enum(["complete", "partial", "no_data", "failed"]),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  periods: json.nullable(),
  freshness: z.array(json).max(10),
  summary: json.default({}),
  analysis: json.default({}),
  check: json.default({}),
  usage: json.default({}),
  recommendations: z.array(recommendation).max(300).default([]),
};
const metricValue = z.object({ value: z.number().finite().nullable(), previous: z.number().finite().nullable(), basis, source: z.enum(["gsc", "ga4", "cms", "rule", "dataforseo"]), unit: z.string().max(40), note: z.string().max(300).optional() });
const articleRow = z.object({
  articleId: z.string().uuid(),
  path: z.string().trim().min(1).max(300),
  labels: z.array(z.string().regex(/^[a-z_]{2,40}$/)).max(12),
  metrics: z.record(z.string(), metricValue),
  deep: z.boolean(),
  health: z.enum(["growing", "stable", "declining", "unknown"]).nullable().optional(),
  summary: z.string().max(2000).nullable().optional(),
  findings: z.array(json).max(30).default([]),
  refreshNeeded: z.boolean().nullable().optional(),
});
const auditBody = z.object({ ...reportBase, windowDays: z.union(WINDOW_DAYS.map((d) => z.literal(d)) as [z.ZodLiteral<7>, z.ZodLiteral<30>, z.ZodLiteral<60>, z.ZodLiteral<90>]), articles: z.array(articleRow).max(2000).default([]) });
const strategyBody = z.object(reportBase);

function invalid(e: z.ZodError): never {
  throw new CallbackError(`Invalid request: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
}

// --- data -----------------------------------------------------------------------------------------------------------

export async function auditDataCallback(raw: unknown, now = new Date()) {
  const r = z.object({ runId: z.string().min(1).max(200), windowDays: z.number().int() }).safeParse(raw ?? {});
  if (!r.success) invalid(r.error);
  if (!(WINDOW_DAYS as readonly number[]).includes(r.data.windowDays)) throw new CallbackError(`Invalid request: windowDays must be one of ${WINDOW_DAYS.join(", ")}.`, 400, "invalid");
  const db = await getDb();
  const s = await getSeoSettings();
  const data = await windowData(db, s, r.data.windowDays as WindowDays, now);
  const freshness = await dataFreshness(db, s, { now, window: data.periods?.current ?? null });
  return { ...data, freshness, status: data.asOf ? "ok" : "no_data" };
}

export async function strategyDataCallback(raw: unknown, now = new Date()) {
  const r = z.object({ runId: z.string().min(1).max(200) }).safeParse(raw ?? {});
  if (!r.success) invalid(r.error);
  const db = await getDb();
  const s = await getSeoSettings();
  const data = await strategyData(db, s, now);
  const freshness = await dataFreshness(db, s, { now, window: data.periods?.current ?? null });
  return { ...data, freshness, status: data.asOf ? "ok" : "no_data" };
}

// --- store ----------------------------------------------------------------------------------------------------------

type Rec = z.output<typeof recommendation>;

/** How sure the evidence lets us be: only measurements → high; measurements and estimates → medium; no measurement → low. */
export function confidenceOf(ev: Rec["evidence"]): "high" | "medium" | "low" {
  const actual = ev.filter((e) => e.basis === "actual").length;
  if (!actual) return "low";
  return actual === ev.length ? "high" : "medium";
}

const PRIORITY_GAP = { high: 0.9, medium: 0.6, low: 0.3 } as const;

async function storeRecommendations(db: Db, kind: keyof typeof FLOW_OF, reportId: string, recs: Rec[], analysisDate: string) {
  const s = await getSeoSettings();
  const origin = siteOrigin();
  const ids = [...new Set(recs.map((r) => r.articleId).filter((x): x is string => Boolean(x)))];
  const posts = new Map(
    ids.length
      ? rowsOf<{ id: string; path: string }>(await db.execute(sql`select id::text, '/' || collection || '/' || slug as path from post where deleted_at is null and status = 'published' and id = any(${`{${ids.join(",")}}`}::uuid[])`)).map((p) => [p.id, p.path])
      : [],
  );
  const maxImpr = Math.max(1, ...recs.flatMap((r) => r.evidence.filter((e) => e.metric.startsWith("impressions") && e.basis === "actual" && e.value !== null).map((e) => e.value!)));
  let created = 0;
  let refreshed = 0;
  let reviewed = 0;
  let dropped = 0;
  for (const r of recs) {
    const path = r.articleId ? posts.get(r.articleId) : null;
    if (r.articleId && !path) {
      dropped++; // not a published article (deleted or unpublished since the data was read)
      continue;
    }
    if (!r.articleId && r.kind !== "new_topic" && !r.query) {
      dropped++;
      continue;
    }
    const impressions = Math.max(0, ...r.evidence.filter((e) => e.metric.startsWith("impressions") && e.basis === "actual" && e.value !== null).map((e) => e.value!));
    const c: Candidate = {
      fingerprint: fingerprint("crew", FLOW_OF[kind], r.kind, r.articleId ?? (r.query || r.title || r.problem).toLowerCase()),
      category: CATEGORY_OF[r.kind],
      ruleKey: `crew.${kind}.${r.kind}`,
      articleId: r.articleId,
      url: path ? `${origin.protocol}//${origin.host}${path}` : null,
      query: r.query ?? null,
      problem: r.kind === "new_topic" && r.title ? `${r.title}: ${r.problem}` : r.problem,
      proposedAction: r.action,
      evidence: r.evidence.map((e) => ({ ...e, detail: { ...(e.detail ?? {}), basis: e.basis } })),
      inputs: { relevance: 1, qualityGap: PRIORITY_GAP[r.priority], ...(impressions ? { searchOpportunity: logNorm(impressions, maxImpr) } : {}), effort: clamp01(r.kind === "metadata" || r.kind === "internal_linking" ? 0.9 : 0.5) },
      confidence: confidenceOf(r.evidence),
      expectedImpact: r.expectedImpact || "Qualitative only: no traffic or ranking change is forecast.",
      origin: "crew",
      reportId,
      explanation: r.rationale || null,
      promptVersion: PROMPT_VERSION[kind],
    };
    const res = await storeCandidate(db, c, s, analysisDate);
    if (res.status === "created") created++;
    else if (res.status === "refreshed") refreshed++;
    else reviewed++;
  }
  return { created, refreshed, reviewed, dropped };
}

async function insertReport(db: Db, kind: keyof typeof FLOW_OF, b: z.output<typeof strategyBody> & { windowDays?: number }) {
  // A retried store for the same run replaces its report (articles cascade; its recommendations are re-linked below).
  await db.execute(sql`delete from seo_performance_reports where run_id = ${b.runId} and kind = ${kind}`);
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_performance_reports (kind, window_days, run_id, status, as_of, periods, freshness, summary, analysis, "check", usage)
      values (${kind}, ${b.windowDays ?? null}, ${b.runId}, ${b.status}, ${b.asOf}, ${JSON.stringify(b.periods ?? {})}::jsonb, ${JSON.stringify(b.freshness)}::jsonb,
        ${JSON.stringify(b.summary)}::jsonb, ${JSON.stringify(b.analysis)}::jsonb, ${JSON.stringify(b.check)}::jsonb, ${JSON.stringify(b.usage)}::jsonb)
      returning id::text`),
  );
  return row!.id;
}

async function finish(db: Db, kind: keyof typeof FLOW_OF, reportId: string, b: { runId: string; status: string; recommendations: Rec[]; asOf: string | null }, extra: Record<string, unknown>) {
  const recs = await storeRecommendations(db, kind, reportId, b.recommendations, b.asOf ?? new Date().toISOString().slice(0, 10));
  await db.execute(sql`update seo_performance_reports set recommendations = ${recs.created + recs.refreshed} where id = ${reportId}`);
  await audit({ id: null, label: FLOW_OF[kind] }, `seo.performance_report.${kind}`, reportId, { runId: b.runId, status: b.status, ...recs, ...extra });
  log.info("performance report stored", { operation: FLOW_OF[kind], outcome: `${b.status}: ${recs.created} new, ${recs.refreshed} refreshed, ${recs.reviewed} already reviewed, ${recs.dropped} dropped` });
  return { reportId, recommendations: recs };
}

export async function auditStoreCallback(raw: unknown) {
  const r = auditBody.safeParse(raw ?? {});
  if (!r.success) invalid(r.error);
  const b = r.data;
  const db = await getDb();
  const reportId = await insertReport(db, "content_performance", b);
  const ids = [...new Set(b.articles.map((a) => a.articleId))];
  const live = new Set(ids.length ? rowsOf<{ id: string }>(await db.execute(sql`select id::text from post where deleted_at is null and id = any(${`{${ids.join(",")}}`}::uuid[])`)).map((p) => p.id) : []);
  let articles = 0;
  for (const a of b.articles) {
    if (!live.has(a.articleId)) continue;
    await db.execute(sql`
      insert into seo_performance_articles (report_id, article_id, path, labels, metrics, deep, health, summary, findings, refresh_needed)
      values (${reportId}, ${a.articleId}, ${a.path}, ${`{${a.labels.join(",")}}`}::text[], ${JSON.stringify(a.metrics)}::jsonb, ${a.deep}, ${a.health ?? null}, ${a.summary ?? null}, ${JSON.stringify(a.findings)}::jsonb, ${a.refreshNeeded ?? null})
      on conflict (report_id, article_id) do nothing`);
    articles++;
  }
  return { ...(await finish(db, "content_performance", reportId, b, { windowDays: b.windowDays, articles })), articles };
}

export async function strategyStoreCallback(raw: unknown) {
  const r = strategyBody.safeParse(raw ?? {});
  if (!r.success) invalid(r.error);
  const db = await getDb();
  const reportId = await insertReport(db, "seo_strategy", r.data);
  return finish(db, "seo_strategy", reportId, r.data, {});
}
