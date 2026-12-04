import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import type { Actor } from "../posts";
import { CallbackError } from "../seo-agent/callbacks";
import { intentOf, isNearDuplicateTitle, themeOf } from "../seo-intel/editorial";
import { DEFAULT_RANKING_SETTINGS, rankingSettingsSchema, type RankingSettings, type TopicModel } from "./ranking-policy";
import { batchOf, computeFactors, explain, scoreTopic, type Factors, type KeywordMetrics, type Score, type TopicContext, type TopicInput } from "./ranking-score";
import { getValidationSettings, OUTCOMES, storedVerdict, validationGate, type Outcome, type Override, type Verdict } from "./validation";

/**
 * Topic ranking and selection (D-151). The web app scores discovered topics (cheap: database reads and arithmetic),
 * shortlists them by the owner's rules, and turns each planned topic into an editorial calendar entry. Planning (the
 * proposed title, keywords, intent, outline and why it is an opportunity) is the Editorial planning crew's, in the
 * SEO agent (editorial_selection_flow), which calls back here.
 *
 *   POST /editorial/ranking/score  score every open topic, select by the owner's rules (or the topics a person picked)
 *   POST /editorial/ranking/plan   a selected topic's plan → calendar entry (proposed slot), the topic marked scheduled
 */
export const RANKING_SETTINGS_KEY = "editorial_ranking";

function merge(raw: unknown): RankingSettings {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<RankingSettings>;
  const merged = {
    ...DEFAULT_RANKING_SETTINGS,
    ...v,
    weights: { ...DEFAULT_RANKING_SETTINGS.weights, ...(v.weights ?? {}) },
    categories: { ...DEFAULT_RANKING_SETTINGS.categories, ...(v.categories ?? {}) },
    selection: { ...DEFAULT_RANKING_SETTINGS.selection, ...(v.selection ?? {}) },
  };
  const parsed = rankingSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : { ...DEFAULT_RANKING_SETTINGS };
}

export async function getRankingSettings(): Promise<RankingSettings> {
  const db = await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, RANKING_SETTINGS_KEY));
  return merge(row?.value);
}

export class RankingSettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveRankingSettings(raw: unknown, actorId: string | null) {
  const parsed = rankingSettingsSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new RankingSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const before = await getRankingSettings();
  const after = parsed.data;
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: RANKING_SETTINGS_KEY, value: after, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: after, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after };
}

/** The active topic model (trained and evaluated by the SEO feedback loop), or null. */
export async function activeTopicModel(db?: Db): Promise<TopicModel | null> {
  db ??= await getDb();
  const [m] = rowsOf<{ version: number; coefficients: TopicModel["coefficients"]; intercept: number; means: TopicModel["means"]; metrics: Record<string, number>; n_samples: number }>(
    await db.execute(sql`select version, coefficients, intercept, means, metrics, n_samples from seo_topic_models where active limit 1`),
  ).map((r) => r);
  return m ? { version: Number(m.version), coefficients: m.coefficients, intercept: Number(m.intercept), means: m.means ?? {}, metrics: m.metrics ?? {}, nSamples: Number(m.n_samples) } : null;
}

/** The research part of a topic's verdict (D-162, validationResultCallback). */
type ResearchNote = { outcome?: string; reason?: string; premise?: string | null; facts?: string[]; caveats?: string[] };
type CandidateRow = { id: string; title: string; summary: string; keywords: string[] | string | null; category: string | null; time_sensitive: boolean; sources: unknown; signals: Record<string, unknown> | null; site_match: { path?: string; title?: string; score?: number } | null; status: string; first_seen_at: string; score: number | null; validation: { outcome?: Outcome; reason?: string; override?: Override; research?: ResearchNote } | null };

const asList = (v: string[] | string | null): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")).filter(Boolean) : []);
const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
const queriesOf = (c: { title: string; keywords: string[] }) => [...new Set([c.title.replace(/#/g, " ").replace(/\s+/g, " ").trim().toLowerCase(), ...c.keywords.map((k) => k.toLowerCase())])].filter((q) => q.length > 1 && q.length <= 80);

/** The category a topic belongs to: its own, a news topic's category, else the editorial theme's. */
function categoryOf(c: { category: string | null; title: string; keywords: string[]; signals: Record<string, unknown> }, topicCategories: Map<string, string>): string | null {
  if (c.category) return c.category;
  for (const slug of Array.isArray(c.signals.news_topic_slugs) ? (c.signals.news_topic_slugs as string[]) : []) {
    const cat = topicCategories.get(slug);
    if (cat) return cat;
  }
  return themeOf(`${c.title} ${c.keywords.join(" ")}`)?.category ?? null;
}

export type RankedTopic = { id: string; title: string; summary: string; keywords: string[]; category: string | null; timeSensitive: boolean; sources: unknown[]; signals: Record<string, unknown>; siteMatch: CandidateRow["site_match"]; status: string; factors: Factors; score: Score; intent: string | null; metrics: KeywordMetrics[]; explanation: string; validation: CandidateRow["validation"] };

/**
 * Score every open topic (discovered or selected-but-not-planned) and store score, factors and explanation. `persist:
 * false` scores without storing (topic validation reads a selected topic without replacing its explanation).
 */
export async function scoreCandidates(opts: { ids?: string[]; now?: Date; persist?: boolean } = {}, db?: Db): Promise<RankedTopic[]> {
  db ??= await getDb();
  const settings = await getRankingSettings();
  const model = settings.useModel ? await activeTopicModel(db) : null;
  const rows = rowsOf<CandidateRow>(
    opts.ids?.length
      ? await db.execute(sql`select * from seo_topic_candidates where id = any(${`{${opts.ids.join(",")}}`}::uuid[])`)
      : await db.execute(sql`select * from seo_topic_candidates where status in ('discovered', 'selected') order by last_seen_at desc limit 500`),
  );
  if (!rows.length) return [];
  const topicCategories = new Map(rowsOf<{ slug: string; category_slug: string | null }>(await db.execute(sql`select slug, category_slug from news_topics where category_slug is not null`)).map((r) => [r.slug, r.category_slug!]));
  const allQueries = [...new Set(rows.flatMap((r) => queriesOf({ title: r.title, keywords: asList(r.keywords) })))];
  const metricsRows = allQueries.length
    ? rowsOf<{ query: string; search_volume: number | null; keyword_difficulty: number | null; competition: number | null; main_intent: string | null; monthly_searches: { volume: number | null }[] | null }>(
        await db.execute(sql`select query, search_volume, keyword_difficulty, competition, main_intent, monthly_searches from seo_keyword_metrics where query = any(${textArray(allQueries)}::text[])`),
      )
    : [];
  const byQuery = new Map(metricsRows.map((m) => [m.query.toLowerCase(), { query: m.query, searchVolume: m.search_volume, keywordDifficulty: m.keyword_difficulty, competition: m.competition, mainIntent: m.main_intent, monthly: (m.monthly_searches ?? []).map((x) => x.volume).filter((x): x is number => typeof x === "number") } satisfies KeywordMetrics]));
  const perCategory = new Map(
    rowsOf<{ category: string; per_post: number }>(
      await db.execute(sql`
        select p.category, sum(g.clicks)::float8 / greatest(count(distinct p.id), 1) as per_post
        from seo_gsc_page_daily g join seo_url_map m on m.url = g.page join post p on p.id = m.article_id
        where g.search_type = 'web' and g.date >= current_date - 28 and p.status = 'published' and p.deleted_at is null
        group by p.category`),
    ).map((r) => [r.category, Number(r.per_post)]),
  );
  const bestCategory = perCategory.size ? Math.max(...perCategory.values()) : null;

  const prepared: { row: CandidateRow; topic: TopicInput; ctx: TopicContext; keywords: string[] }[] = [];
  for (const r of rows) {
    const keywords = asList(r.keywords);
    const signals = (r.signals ?? {}) as Record<string, unknown>;
    const sources = Array.isArray(r.sources) ? (r.sources as { kind?: string }[]) : [];
    const category = categoryOf({ category: r.category, title: r.title, keywords, signals }, topicCategories);
    const metrics = queriesOf({ title: r.title, keywords }).map((q) => byQuery.get(q)).filter((m): m is KeywordMetrics => Boolean(m));
    const best = [...metrics].sort((a, b) => (b.searchVolume ?? -1) - (a.searchVolume ?? -1))[0];
    const intent = best?.mainIntent ?? intentOf(r.title.toLowerCase());
    prepared.push({
      row: r,
      keywords,
      topic: { title: r.title, keywords, category, timeSensitive: r.time_sensitive, signals, firstSeenAt: new Date(r.first_seen_at).toISOString(), sourceKinds: [...new Set(sources.map((s) => String(s.kind ?? "")))] },
      ctx: {
        metrics,
        intent,
        onTheme: (Array.isArray(signals.news_topic_slugs) && (signals.news_topic_slugs as unknown[]).length > 0) || Boolean(themeOf(`${r.title} ${keywords.join(" ")}`)),
        categoryClicks: category ? (perCategory.get(category) ?? null) : null,
        bestCategoryClicks: bestCategory,
      },
    });
  }
  const batch = batchOf(prepared.map((p) => ({ topic: p.topic, ctx: p.ctx })));
  const out: RankedTopic[] = [];
  for (const p of prepared) {
    const factors = computeFactors(p.topic, p.ctx, batch, settings);
    const score = scoreTopic(factors, settings, model);
    const explanation = explain(score);
    if (opts.persist !== false)
      await db.execute(sql`
      update seo_topic_candidates set score = ${score.score}, factors = ${JSON.stringify({ values: factors, contributions: score.contributions, missing: score.missing, weighted: score.weighted, intent: p.ctx.intent })}::jsonb,
        explanation = ${explanation}, model_version = ${score.method}, category = coalesce(category, ${p.topic.category}), updated_at = now()
      where id = ${p.row.id}`);
    out.push({ id: p.row.id, title: p.row.title, summary: p.row.summary, keywords: p.keywords, category: p.topic.category, timeSensitive: p.row.time_sensitive, sources: Array.isArray(p.row.sources) ? p.row.sources : [], signals: p.topic.signals, siteMatch: p.row.site_match, status: p.row.status, factors, score, intent: p.ctx.intent, metrics: p.ctx.metrics, explanation, validation: p.row.validation ?? null });
  }
  return out.sort((a, b) => (b.score.score ?? -1) - (a.score.score ?? -1));
}

/** Titles a new entry must not repeat: open calendar entries and articles published in the last year. */
async function takenTitles(db: Db): Promise<string[]> {
  const rows = rowsOf<{ title: string }>(
    await db.execute(sql`
      select title from seo_editorial_calendar where status not in ('dropped')
      union all select title from post where deleted_at is null and status in ('published', 'scheduled') and coalesce(published_at, saved_at) > now() - interval '365 days'`),
  );
  return rows.map((r) => r.title);
}

export type Decision = { id: string; decision: "selected" | "rejected" | "kept" | "routed"; reason: string; validation?: { outcome: Outcome; reason: string } };

/**
 * Select by the owner's rules: allowed categories, not a repeat of an open entry or a recent article, not already
 * covered by the site (unless time-sensitive), at or above the minimum score, at most maxPerRun. `picked`: topics a
 * person selected, which skip the score rules (never the repeat check). With topic validation on (D-161), a topic
 * that passes those rules is validated before it is selected (picked ones too, unless a person pressed Add anyway):
 * one that is not valid becomes a recommendation (routed) or is rejected, and does not count towards maxPerRun.
 * Returns the decisions, the selected topics and, with validation on, how many topics got each outcome.
 */
export async function shortlist(ranked: RankedTopic[], picked: Set<string>, actorLabel: string, db?: Db): Promise<{ selected: RankedTopic[]; decisions: Decision[]; validated: Record<Outcome, number> | null }> {
  db ??= await getDb();
  const settings = await getRankingSettings();
  const titles = await takenTitles(db);
  const gate = await validationGate(db);
  const validated = gate ? (Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<Outcome, number>) : null;
  const decisions: Decision[] = [];
  const selected: RankedTopic[] = [];
  for (const t of ranked) {
    if (!["discovered", "selected"].includes(t.status)) continue;
    const dup = isNearDuplicateTitle(t.title, titles);
    const isPicked = picked.has(t.id);
    let reason: string | null = null;
    let reject = false;
    if (dup) {
      reason = `Rejected: it repeats "${dup}", already on the calendar or published.`;
      reject = true;
    } else if (!isPicked && settings.categories.allowed.length && (!t.category || !settings.categories.allowed.includes(t.category))) reason = `Not selected: its category (${t.category ?? "none"}) is not one you allow.`;
    else if (!isPicked && t.signals.site_covered === true && !t.timeSensitive) {
      reason = `Rejected: the site already covers it (${t.siteMatch?.path ?? "an article"}).`;
      reject = true;
    } else if (!isPicked && settings.selection.minScore === null) reason = "Ranked only: no minimum score is set, so topics are selected by a person.";
    else if (!isPicked && (t.score.score === null || t.score.score < settings.selection.minScore!)) reason = `Not selected: below your minimum score (${Math.round((settings.selection.minScore ?? 0) * 100)}%).`;
    else if (!isPicked && settings.selection.maxPerRun !== null && selected.length >= settings.selection.maxPerRun) reason = `Not selected: this run's cap of ${settings.selection.maxPerRun} was reached by higher scores.`;
    if (reason) {
      const why = explain(t.score, reason);
      if (reject) await db.execute(sql`update seo_topic_candidates set status = 'rejected', decided_at = now(), explanation = ${why}, updated_at = now() where id = ${t.id} and status in ('discovered', 'selected')`);
      else await db.execute(sql`update seo_topic_candidates set explanation = ${why}, updated_at = now() where id = ${t.id}`);
      decisions.push({ id: t.id, decision: reject ? "rejected" : "kept", reason });
      continue;
    }
    let verdict: Verdict | null = null;
    if (gate && validated) {
      verdict = await gate.check(t);
      validated[verdict.outcome]++;
      if (verdict.outcome !== "valid") {
        const why = explain(t.score, verdict.reason);
        const r = await gate.apply(t, verdict, why);
        decisions.push({ id: t.id, decision: r.status, reason: verdict.reason, validation: { outcome: verdict.outcome, reason: verdict.reason } });
        continue;
      }
    }
    const chosen = isPicked ? `Selected by ${actorLabel}.` : "Selected: at or above your minimum score.";
    const why = explain(t.score, verdict ? `${chosen} ${verdict.reason}` : chosen);
    await db.execute(sql`
      update seo_topic_candidates set status = 'selected', decided_at = now(), selected_by = ${isPicked ? actorLabel : "editorial-automation"}, explanation = ${why},
        validation = coalesce(${verdict ? JSON.stringify(storedVerdict(verdict)) : null}::jsonb, validation), validated_at = case when ${verdict !== null} then now() else validated_at end, updated_at = now()
      where id = ${t.id}`);
    titles.push(t.title);
    selected.push({ ...t, status: "selected", explanation: why, validation: verdict ? { outcome: verdict.outcome, reason: verdict.reason, override: verdict.override } : t.validation });
    decisions.push({ id: t.id, decision: "selected", reason: why, ...(verdict ? { validation: { outcome: verdict.outcome, reason: verdict.reason } } : {}) });
  }
  return { selected, decisions, validated };
}

/** A person rejects a topic (with a reason) or puts a rejected one back to discovered. */
export async function decideTopic(id: string, decision: "reject" | "restore", reason: string, actor: { id: string | null; label: string }): Promise<void> {
  const db = await getDb();
  const done = rowsOf<{ id: string }>(
    decision === "reject"
      ? await db.execute(sql`update seo_topic_candidates set status = 'rejected', decided_at = now(), explanation = ${`Rejected by ${actor.label}${reason ? `: ${reason}` : "."}`}, updated_at = now() where id = ${id} and status in ('discovered', 'selected') returning id`)
      : await db.execute(sql`update seo_topic_candidates set status = 'discovered', decided_at = null, selected_by = null, updated_at = now() where id = ${id} and status = 'rejected' returning id`),
  );
  if (!done.length) throw new CallbackError("That topic cannot change this way now.", 409, "conflict");
  await audit({ id: actor.id, label: actor.label }, `editorial.topic.${decision}`, id, { reason: reason || null });
}

/** A topic as the planning crew (and the Topic validation crew) take it: its evidence, without the signal history. */
export const plannerTopic = (t: RankedTopic) => ({
  id: t.id,
  title: t.title,
  summary: t.summary,
  keywords: t.keywords,
  category: t.category,
  timeSensitive: t.timeSensitive,
  intent: t.intent,
  score: t.score.score,
  method: t.score.method,
  explanation: t.explanation,
  sources: t.sources.slice(0, 12),
  signals: Object.fromEntries(Object.entries(t.signals).filter(([k]) => k !== "history")),
  siteMatch: t.siteMatch,
  keywordMetrics: t.metrics.slice(0, 8),
});

// --- Callbacks --------------------------------------------------------------------------------------------------

const scoreBody = z.object({ runId: z.string().min(1).max(100), candidateIds: z.array(z.string().uuid()).max(50).default([]), actor: z.string().max(200).nullable().optional() });

/** POST /editorial/ranking/score — score, decide, and return the selected topics with what the planner needs. */
export async function rankingScoreCallback(raw: unknown) {
  const r = scoreBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const db = await getDb();
  const ranked = await scoreCandidates({}, db);
  const picked = new Set(r.data.candidateIds);
  // Topics a person picked are scored too even when they are not open any more (e.g. picked again after a rejection).
  const extra = r.data.candidateIds.filter((id) => !ranked.some((t) => t.id === id));
  if (extra.length) {
    await db.execute(sql`update seo_topic_candidates set status = 'discovered', decided_at = null where id = any(${`{${extra.join(",")}}`}::uuid[]) and status = 'rejected'`);
    ranked.push(...(await scoreCandidates({ ids: extra }, db)));
  }
  const pool = picked.size ? ranked.filter((t) => picked.has(t.id)) : ranked;
  const { selected, decisions, validated } = await shortlist(pool, picked, r.data.actor || "a person", db);
  const [settings, validation] = await Promise.all([getRankingSettings(), getValidationSettings(db)]);
  log.info("topics ranked", { operation: "editorial_ranking", outcome: `${selected.length} selected of ${ranked.length}`, ...(validated ? { validated } : {}) });
  return {
    ranked: ranked.length,
    selected: selected.map(plannerTopic),
    // D-162: the selection run hands the selected topics to topic_validation_flow (research, then planning).
    research: validation.enabled && validation.research,
    decisions: decisions.length,
    // Topic validation (D-161): null when it is off; else how many topics got each outcome and what happened to each.
    validation: validated && {
      ...validated,
      topics: decisions.flatMap((d) => (d.validation ? [{ id: d.id, title: pool.find((t) => t.id === d.id)?.title ?? "", ...d.validation }] : [])).slice(0, 20),
    },
    weightsSet: Object.values(settings.weights).some((w) => w !== null),
    categories: rowsOf<{ slug: string }>(await db.execute(sql`select slug from category order by sort`)).map((c) => c.slug),
  };
}

const planBody = z.object({
  runId: z.string().min(1).max(100),
  candidateId: z.string().uuid(),
  plan: z.object({
    title: z.string().trim().min(5).max(200),
    primaryKeyword: z.string().trim().max(120).default(""),
    secondaryKeywords: z.array(z.string().trim().min(1).max(120)).max(15).default([]),
    intent: z.string().trim().max(40).default(""),
    audience: z.string().trim().max(300).default(""),
    angle: z.string().trim().max(1000).default(""),
    outline: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
    gapAnalysis: z.string().trim().max(1500).default(""),
    seoOpportunity: z.string().trim().max(1500).default(""),
    category: z.string().trim().regex(/^[a-z0-9-]{1,60}$/).nullable().optional(),
    timeSensitive: z.boolean().optional(),
  }),
  /** The plan came from the deterministic fallback, not the planning crew (the crew failed or is off). */
  fallback: z.boolean().default(false),
});

/** The research's confirmed facts and caveats, as notes for the writer ("" when there is no research). */
function researchNotes(r: ResearchNote | undefined): string {
  if (!r) return "";
  return [r.facts?.length ? `Checked before planning: ${r.facts.join("; ")}` : "", r.caveats?.length ? `Do not claim without checking: ${r.caveats.join("; ")}` : ""].filter(Boolean).join("\n");
}

/**
 * POST /editorial/ranking/plan — a planned topic becomes an editorial calendar entry with a proposed publication time
 * (the publishing limits, news first, categories spread when asked), its writing starts as the preparation lead says,
 * and the topic is marked scheduled. Idempotent per topic (calendar fingerprint "topic:<id>").
 */
export async function rankingPlanCallback(raw: unknown, now = new Date()) {
  const r = planBody.safeParse(raw ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const { candidateId, plan, runId, fallback } = r.data;
  const db = await getDb();
  const [c] = rowsOf<CandidateRow & { factors: Record<string, unknown> | null; model_version: string | null; explanation: string | null; calendar_id: string | null }>(await db.execute(sql`select * from seo_topic_candidates where id = ${candidateId}`));
  if (!c) throw new CallbackError("Topic not found.", 404, "not_found");
  if (c.calendar_id) return { calendarId: c.calendar_id, existing: true };
  if (c.status !== "selected") throw new CallbackError(`This topic is ${c.status}, not selected.`, 409, "conflict");
  const timeSensitive = plan.timeSensitive ?? c.time_sensitive;
  const category = plan.category ?? c.category ?? null;
  const [{ getEditorialSettings }, pipeline, cal, settingsSeo] = await Promise.all([import("./settings"), import("./pipeline"), import("../seo-intel/calendar"), import("../seo-intel/settings").then((m) => m.getSeoSettings())]);
  const editorial = await getEditorialSettings();
  const ranking = await getRankingSettings();
  // Evergreen topics leave time to prepare when a preparation lead is set; news goes into the earliest slot.
  const lead = !timeSensitive && editorial.preparation.leadHours !== null ? editorial.preparation.leadHours * 3_600_000 : pipeline.MIN_LEAD_MS;
  const slot = await pipeline.proposeSlot(editorial, new Date(now.getTime() + lead), null, db, ranking.spreadCategories && category ? { category } : undefined);
  const sources = (Array.isArray(c.sources) ? (c.sources as { kind?: string; url?: string; title?: string; publisher?: string }[]) : []).filter((s) => s.url && /^https:\/\//.test(s.url)).slice(0, 10);
  const signals = (c.signals ?? {}) as Record<string, number | string | boolean | null>;
  const band = c.score === null ? "low" : c.score >= settingsSeo.thresholds.bandHigh ? "high" : c.score >= settingsSeo.thresholds.bandMedium ? "medium" : "low";
  const evidence = [
    c.score !== null ? { metric: "topic_score", period: "current", value: Math.round(Number(c.score) * 100), source: "ranking" } : null,
    typeof signals.x_trend_posts === "number" ? { metric: "x_trend_posts", period: "current", value: signals.x_trend_posts, source: "x" } : null,
    typeof signals.x_velocity === "number" ? { metric: "x_velocity", period: "day", value: signals.x_velocity, source: "x" } : null,
    typeof signals.news_source_count === "number" ? { metric: "news_sources", period: "current", value: signals.news_source_count, source: "news" } : null,
    typeof signals.gsc_impressions === "number" ? { metric: "impressions", period: "28d", value: signals.gsc_impressions, source: "gsc" } : null,
  ].filter((e): e is { metric: string; period: string; value: number; source: string } => e !== null);
  const calendarId = await cal.createItemWithMeta(
    {
      title: plan.title,
      ...(category ? { category } : {}),
      ...(slot ? { targetDate: cal.istDateOf(slot.toISOString()), targetTime: cal.istTimeOf(slot.toISOString()) } : {}),
      // What the Topic validation crew checked (D-162) reaches the writer: the brief's notes.
      notes: [plan.seoOpportunity, researchNotes(c.validation?.research)].filter(Boolean).join("\n\n").slice(0, 2000),
    },
    {
      fingerprint: `topic:${candidateId}`,
      source: "discovery",
      actor: fallback ? "editorial_selection_flow (fallback plan)" : "editorial_selection_flow",
      kind: "editorial_idea",
      cluster: plan.primaryKeyword || null,
      priorityScore: c.score === null ? 0 : Number(c.score),
      priorityBand: band,
      selected: { candidateId, score: c.score, method: c.model_version, explanation: c.explanation },
      brief: {
        intent: plan.intent || ((c.factors as { intent?: string } | null)?.intent ?? ""),
        audience: plan.audience,
        gap: plan.gapAnalysis || plan.angle,
        outline: plan.outline,
        supportingQueries: plan.secondaryKeywords,
        targetKeyword: plan.primaryKeyword,
        primaryKeyword: plan.primaryKeyword,
        secondaryKeywords: plan.secondaryKeywords,
        angle: plan.angle,
        seoOpportunity: plan.seoOpportunity,
        collection: timeSensitive ? "news" : "blog",
        tags: [...new Set([plan.primaryKeyword, ...plan.secondaryKeywords].filter(Boolean))].slice(0, 6),
        sources: sources.map((s) => ({ title: s.title || s.url, url: s.url, publisher: s.publisher || "" })),
        topic: { candidateId, score: c.score, method: c.model_version, explanation: c.explanation, factors: (c.factors as { values?: unknown } | null)?.values ?? null, sourceKinds: [...new Set((Array.isArray(c.sources) ? (c.sources as { kind?: string }[]) : []).map((s) => s.kind))], planned: fallback ? "fallback" : "planning crew", runId, validation: c.validation?.outcome ? { outcome: c.validation.outcome, reason: c.validation.reason ?? "", ...(c.validation.research ? { research: { outcome: c.validation.research.outcome ?? "", reason: c.validation.research.reason ?? "", premise: c.validation.research.premise ?? null } } : {}) } : null },
        assignedFlow: "new_article_flow",
      },
      evidence,
    },
  );
  const id = calendarId ?? rowsOf<{ id: string }>(await db.execute(sql`select id from seo_editorial_calendar where fingerprint = ${`topic:${candidateId}`}`))[0]?.id ?? null;
  if (!id) throw new CallbackError("The calendar entry could not be created.", 500, "internal");
  await db.execute(sql`update seo_topic_candidates set status = 'scheduled', calendar_id = ${id}, planned_at = now(), updated_at = now() where id = ${candidateId}`);
  // Writing starts now when the entry has a date and no preparation lead holds it back (orchestrate.draftIfScheduled).
  let drafting = false;
  if (calendarId && slot) {
    try {
      const { draftIfScheduled } = await import("../seo-agent/orchestrate");
      const actor = await pipeline.automationActor(db);
      drafting = Boolean(await draftIfScheduled(calendarId, actor as Actor));
    } catch (err) {
      log.warn("selected topic not drafted yet", { operation: "editorial_plan", err });
    }
  }
  return { calendarId: id, existing: !calendarId, targetDate: slot ? cal.istDateOf(slot.toISOString()) : null, targetTime: slot ? cal.istTimeOf(slot.toISOString()) : null, drafting };
}
