import { DEFAULT_OPPORTUNITY_WEIGHTS, OPPORTUNITY_FACTOR_INFO, OPPORTUNITY_FACTORS, type OpportunityFactor, type OpportunityWeights } from "./ranking-policy";

/**
 * Phase 05 (D-343): topic validation outcomes, the twelve validation checks and the explainable opportunity score. Pure:
 * no I/O, no model, no clock of its own, so the same input always gives the same result (tests/editorial-opportunity.test.ts).
 *
 * The Editorial Strategist (validate_calendar_topic_flow) judges; this module measures and adds up. Each opportunity
 * factor is a value in [0, 1] with where it came from:
 * - `measured`: from data (DataForSEO, Search Console, discovery signals, the owner's category priority);
 * - `judged`: from the strategist's scores (a model's judgement, labelled as such);
 * - `unavailable`: no data. The factor is left out of the score and its weight is not counted, so a topic without search
 *   history (an emerging technical topic) is neither rejected nor scored down for it. A measured 0 is a real 0.
 * The score is the weighted mean of the available factors; `coverage` is the share of the weight that had data.
 *
 * Factors are stored on the topic when it is validated (seo_topic_candidates.validation.opportunity); the score is
 * computed from them with the owner's current weights wherever it is shown or ranked, so changing a weight re-ranks
 * every topic at once, reproducibly, without validating again.
 */

export const OPPORTUNITY_VERSION = "opportunity-v1";

// --- Outcomes ---------------------------------------------------------------------------------------------------------

/** The seven outcomes a topic's validation can have, as people read them. */
export const TOPIC_OUTCOMES = ["new", "valid", "invalid", "held", "failed", "merged", "refresh"] as const;
export type TopicOutcome = (typeof TOPIC_OUTCOMES)[number];

export const TOPIC_OUTCOME_LABELS: Record<TopicOutcome, string> = {
  new: "New",
  valid: "Valid",
  invalid: "Invalid",
  held: "Held for review",
  failed: "Failed",
  merged: "Merged with existing topic",
  refresh: "Existing article refresh recommended",
};

/**
 * One topic's outcome from what is stored. The database keeps its two columns (status, validation_status); merged and
 * refresh are read from them: a routed topic became a recommendation on an existing article (refresh), and a rejected
 * one whose validation names the topic it repeats was merged into it.
 */
export function topicOutcome(t: { status: string; validationStatus: string; validation?: { decision?: string; mergedInto?: unknown } | null }): TopicOutcome {
  if (t.status === "routed") return "refresh";
  if (t.validation?.decision === "merged" || (t.status === "rejected" && t.validation?.mergedInto)) return "merged";
  if (t.status === "scheduled") return "valid";
  const v = t.validationStatus as TopicOutcome;
  return (["new", "valid", "invalid", "held", "failed"] as const).includes(v as "new") ? v : "new";
}

// --- Inputs -----------------------------------------------------------------------------------------------------------

/** The strategist's scores (0–1, null or absent when it gave none). */
export type JudgedScores = Partial<
  Record<
    | "relevance"
    | "audience_relevance"
    | "search_intent"
    | "seo_opportunity"
    | "originality"
    | "trending_potential"
    | "freshness"
    | "plausibility"
    | "technical_relevance"
    | "practical_value"
    | "source_availability"
    | "evidence_potential",
    number | null
  >
>;

export type OpportunityInput = {
  /** DataForSEO: the largest monthly search volume of the topic's queries, and that keyword's difficulty (0–100). */
  searchVolume: number | null;
  keywordDifficulty: number | null;
  /** Search Console (the site's own pages for the topic's queries, last 28 synced days). synced false: no data yet. */
  searchConsole: { synced: boolean; impressions: number; bestPosition: number | null; ranking: number };
  scores: JudgedScores;
  /** Discovery's measurements (seo_topic_candidates.signals). */
  signals: Record<string, unknown>;
  /** An existing article the strategist found already covers it ("" when none). */
  overlapPath: string;
  /** The owner's priority for the topic's category (0–100), null when its category has none. */
  categoryPriority: number | null;
};

export type FactorStatus = "measured" | "judged" | "unavailable";
export type OpportunityFactorValue = { value: number | null; status: FactorStatus; basis: string };
export type OpportunityFactors = Record<OpportunityFactor, OpportunityFactorValue>;

/** Fixed reference points (not the batch's largest), so a topic's factors do not change with the other topics. */
export const REFERENCE = { searchVolume: 10_000, impressions: 5_000, xVelocityExcess: 9, newsSources: 10, newsBurst: 10, trendRankSpan: 50 } as const;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const unit = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.min(1, Math.max(0, n));
};
const logRef = (x: number, ref: number) => (x <= 0 ? 0 : Math.min(1, Math.log1p(x) / Math.log1p(ref)));
const mean = (xs: (number | null)[]): number | null => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const pct = (x: number) => `${Math.round(x * 100)}%`;
const fmt = (n: number) => Intl.NumberFormat("en").format(Math.round(n));
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

const unavailable = (basis: string): OpportunityFactorValue => ({ value: null, status: "unavailable", basis });
const factor = (value: number, status: Exclude<FactorStatus, "unavailable">, basis: string): OpportunityFactorValue => ({ value: r6(Math.min(1, Math.max(0, value))), status, basis });

/** The seven factors of one topic (pure). */
export function opportunityFactors(i: OpportunityInput): OpportunityFactors {
  const s = i.scores;
  const sc = i.searchConsole;

  // Search demand: measured only. A measured 0 (DataForSEO says 0 searches, or Search Console shows none) is a real 0.
  const demandParts: string[] = [];
  const demand: (number | null)[] = [];
  if (i.searchVolume !== null) {
    demand.push(logRef(i.searchVolume, REFERENCE.searchVolume));
    demandParts.push(`${fmt(i.searchVolume)} searches a month`);
  }
  if (sc.synced && sc.impressions > 0) {
    demand.push(logRef(sc.impressions, REFERENCE.impressions));
    demandParts.push(`${fmt(sc.impressions)} Search Console impressions in 28 days`);
  }
  const demandValue = mean(demand);
  const search_demand =
    demandValue === null ? unavailable("No search volume and no Search Console impressions for its queries yet: not measured, so not counted.") : factor(demandValue, "measured", demandParts.join(", "));

  // Topical relevance: the strategist's judgement.
  const rel = mean([unit(s.relevance), unit(s.audience_relevance)]);
  const topical_relevance = rel === null ? unavailable("The strategist gave no relevance score.") : factor(rel, "judged", `Strategist: relevance ${s.relevance == null ? "n/a" : pct(unit(s.relevance)!)}, audience ${s.audience_relevance == null ? "n/a" : pct(unit(s.audience_relevance)!)}.`);

  // Content gap: deterministic from what ranks and what the strategist found overlapping.
  let content_gap: OpportunityFactorValue;
  if (sc.synced && sc.ranking >= 2) content_gap = factor(0.1, "measured", `${sc.ranking} of your articles already rank in the top 20 for its queries.`);
  else if (sc.synced && sc.ranking === 1) content_gap = factor(0.25, "measured", "One of your articles already ranks in the top 20 for its queries.");
  else if (i.overlapPath.trim()) content_gap = factor(0.4, "judged", `The strategist found that ${i.overlapPath.trim().slice(0, 200)} overlaps it.`);
  else if (sc.synced) content_gap = factor(1, "measured", "None of your articles ranks in the top 20 for its queries, and the strategist found no overlapping article.");
  else content_gap = factor(1, "judged", "The strategist found no overlapping article (Search Console has not synced, so ranking is not checked).");

  // Ranking opportunity: keyword difficulty and the site's best position.
  const rankParts: string[] = [];
  const rank: (number | null)[] = [];
  const kd = num(i.keywordDifficulty);
  if (kd !== null) {
    rank.push(1 - Math.min(100, Math.max(0, kd)) / 100);
    rankParts.push(`keyword difficulty ${Math.round(kd)}`);
  }
  if (sc.synced && sc.bestPosition !== null) {
    const p = sc.bestPosition;
    rank.push(p <= 3 ? 0.2 : p <= 20 ? 0.8 : 0.5);
    rankParts.push(`your best position ${p.toFixed(1)}${p <= 3 ? " (already near the top)" : p <= 20 ? " (close to a gain)" : ""}`);
  }
  const rankValue = mean(rank);
  const ranking_opportunity =
    rankValue !== null
      ? factor(rankValue, "measured", rankParts.join(", "))
      : unit(s.seo_opportunity) !== null
        ? factor(unit(s.seo_opportunity)!, "judged", `No keyword difficulty or position yet: the strategist's SEO opportunity ${pct(unit(s.seo_opportunity)!)}.`)
        : unavailable("No keyword difficulty, no Search Console position and no strategist score.");

  // Trending signals: discovery's measurements and the strategist's trending score.
  const sig = i.signals;
  const trendParts: string[] = [];
  const trend: (number | null)[] = [];
  const velocity = num(sig.x_velocity);
  if (velocity !== null) {
    trend.push(logRef(Math.max(0, velocity - 1), REFERENCE.xVelocityExcess));
    trendParts.push(`X velocity ${velocity.toFixed(2)}`);
  }
  const trendRank = num(sig.x_trend_rank);
  if (trendRank !== null) {
    trend.push(Math.max(0, 1 - (Math.max(trendRank, 1) - 1) / REFERENCE.trendRankSpan));
    trendParts.push(`X trend rank ${Math.round(trendRank)}`);
  }
  const newsSources = num(sig.news_source_count);
  if (newsSources !== null) {
    trend.push(logRef(newsSources, REFERENCE.newsSources));
    trendParts.push(`${fmt(newsSources)} news sources`);
  }
  const burst = num(sig.news_burst);
  if (burst !== null) {
    trend.push(logRef(burst, REFERENCE.newsBurst));
    trendParts.push(`news burst ${burst}`);
  }
  const tp = unit(s.trending_potential);
  if (tp !== null) {
    trend.push(tp);
    trendParts.push(`strategist ${pct(tp)}`);
  }
  const trendValue = mean(trend);
  const measuredTrend = trend.length > (tp !== null ? 1 : 0);
  const trending_signals = trendValue === null ? unavailable("No trend source saw it (X, news) and the strategist gave no trending score.") : factor(trendValue, measuredTrend ? "measured" : "judged", trendParts.join(", "));

  const business_value =
    i.categoryPriority === null ? unavailable("Its category has no priority under Topic ranking → Categories.") : factor(i.categoryPriority / 100, "measured", `Your priority for its category: ${Math.round(i.categoryPriority)}.`);

  const ev = mean([unit(s.originality), unit(s.evidence_potential)]);
  const original_evidence = ev === null ? unavailable("The strategist gave no originality or evidence score.") : factor(ev, "judged", `Strategist: originality ${s.originality == null ? "n/a" : pct(unit(s.originality)!)}, first-hand evidence ${s.evidence_potential == null ? "n/a" : pct(unit(s.evidence_potential)!)}.`);

  return { search_demand, topical_relevance, content_gap, ranking_opportunity, trending_signals, business_value, original_evidence };
}

// --- Score ------------------------------------------------------------------------------------------------------------

export type OpportunityScore = {
  /** Weighted mean of the available factors, 0–1; null when no factor had data. */
  score: number | null;
  /** Share of the weight that had data, 0–1. */
  coverage: number;
  /** Each factor's weighted part of the score (0 for unavailable ones). */
  contributions: Record<OpportunityFactor, number>;
  unavailable: OpportunityFactor[];
  explanation: string;
};

/** The score of stored factors under the given weights (pure). */
export function scoreOpportunity(f: OpportunityFactors, weights: OpportunityWeights = DEFAULT_OPPORTUNITY_WEIGHTS): OpportunityScore {
  let used = 0;
  let sum = 0;
  const total = OPPORTUNITY_FACTORS.reduce((n, k) => n + Math.max(0, weights[k] ?? 0), 0) || 1;
  const unavailableList: OpportunityFactor[] = [];
  for (const k of OPPORTUNITY_FACTORS) {
    const w = Math.max(0, weights[k] ?? 0);
    const v = f[k]?.value ?? null;
    if (v === null) {
      unavailableList.push(k);
      continue;
    }
    used += w;
    sum += w * v;
  }
  const score = used > 0 ? r6(sum / used) : null;
  const contributions = Object.fromEntries(OPPORTUNITY_FACTORS.map((k) => [k, f[k]?.value == null || used === 0 ? 0 : r6(((weights[k] ?? 0) * f[k]!.value!) / used)])) as Record<OpportunityFactor, number>;
  const coverage = r6(used / total);
  return { score, coverage, contributions, unavailable: unavailableList, explanation: explainOpportunity(f, { score, coverage, contributions, unavailable: unavailableList }) };
}

function explainOpportunity(f: OpportunityFactors, o: Pick<OpportunityScore, "score" | "coverage" | "contributions" | "unavailable">): string {
  if (o.score === null) return "No opportunity score: none of its factors has data yet.";
  const parts = OPPORTUNITY_FACTORS.filter((k) => f[k].value !== null)
    .sort((a, b) => o.contributions[b] - o.contributions[a] || OPPORTUNITY_FACTORS.indexOf(a) - OPPORTUNITY_FACTORS.indexOf(b))
    .map((k) => `${OPPORTUNITY_FACTOR_INFO[k].label.toLowerCase()} ${pct(f[k].value!)}${f[k].status === "judged" ? " (judged)" : ""}`);
  let out = `Opportunity ${pct(o.score)} from data for ${pct(o.coverage)} of the weight: ${parts.join(", ")}.`;
  if (o.unavailable.length) out += ` No data for ${o.unavailable.map((k) => OPPORTUNITY_FACTOR_INFO[k].label.toLowerCase()).join(", ")}: left out, not counted as 0.`;
  if (o.coverage < 0.5) out += " Less than half the weight had data, so treat the score as provisional.";
  return out;
}

// --- Ranking ----------------------------------------------------------------------------------------------------------

export type Rankable = { id: string; factors: OpportunityFactors | null; validationScore?: number | null; lastSeenAt?: string | null };
export type RankedTopic<T extends Rankable> = { topic: T; rank: number; opportunity: OpportunityScore | null };

/**
 * Topics best first (pure, deterministic): opportunity score (none last), then coverage (more data first), then the
 * strategist's validation score, then the newest last sighting, then the id. Equal input, equal order.
 */
export function rankByOpportunity<T extends Rankable>(topics: readonly T[], weights: OpportunityWeights = DEFAULT_OPPORTUNITY_WEIGHTS): RankedTopic<T>[] {
  const scored = topics.map((topic) => ({ topic, opportunity: topic.factors ? scoreOpportunity(topic.factors, weights) : null }));
  const time = (s: string | null | undefined) => {
    const t = s ? Date.parse(s) : NaN;
    return Number.isFinite(t) ? t : -Infinity;
  };
  scored.sort((a, b) => {
    const sa = a.opportunity?.score ?? -1;
    const sb = b.opportunity?.score ?? -1;
    if (sb !== sa) return sb - sa;
    const ca = a.opportunity?.coverage ?? 0;
    const cb = b.opportunity?.coverage ?? 0;
    if (cb !== ca) return cb - ca;
    const va = a.topic.validationScore ?? -1;
    const vb = b.topic.validationScore ?? -1;
    if (vb !== va) return vb - va;
    const ta = time(a.topic.lastSeenAt);
    const tb = time(b.topic.lastSeenAt);
    if (tb !== ta) return tb > ta ? 1 : -1;
    return a.topic.id < b.topic.id ? -1 : a.topic.id > b.topic.id ? 1 : 0;
  });
  return scored.map((x, i) => ({ ...x, rank: i + 1 }));
}

/** Stored factors back from JSON (seo_topic_candidates.validation.opportunity.factors), or null when absent or malformed. */
export function factorsOf(v: unknown): OpportunityFactors | null {
  const f = (v && typeof v === "object" ? (v as { factors?: unknown }).factors : null) as Record<string, unknown> | null;
  if (!f || typeof f !== "object") return null;
  const out: Partial<OpportunityFactors> = {};
  for (const k of OPPORTUNITY_FACTORS) {
    const x = f[k] as { value?: unknown; status?: unknown; basis?: unknown } | undefined;
    const value = unit(x?.value);
    const status = x?.status === "measured" || x?.status === "judged" ? x.status : "unavailable";
    out[k] = value === null || status === "unavailable" ? { value: null, status: "unavailable", basis: String(x?.basis ?? "No data.") } : { value, status, basis: String(x?.basis ?? "") };
  }
  return out as OpportunityFactors;
}

// --- The twelve validation checks -------------------------------------------------------------------------------------

export const VALIDATION_CHECKS = [
  "niche",
  "audience",
  "search_intent",
  "existing_articles",
  "duplicates",
  "cannibalization",
  "search_demand",
  "freshness",
  "technical_relevance",
  "originality",
  "trustworthy_sources",
  "practical_value",
] as const;
export type ValidationCheckKey = (typeof VALIDATION_CHECKS)[number];
export type CheckResult = "pass" | "warning" | "fail" | "unavailable";
export type TopicCheck = { key: ValidationCheckKey; label: string; result: CheckResult; detail: string };

export const VALIDATION_CHECK_LABELS: Record<ValidationCheckKey, string> = {
  niche: "Website niche",
  audience: "Target audience",
  search_intent: "Search intent",
  existing_articles: "Existing articles",
  duplicates: "Duplicate topics",
  cannibalization: "Keyword cannibalization",
  search_demand: "Search demand",
  freshness: "Content freshness",
  technical_relevance: "Technical relevance",
  originality: "Originality potential",
  trustworthy_sources: "Trustworthy sources",
  practical_value: "Practical value",
};

/** Below this the strategist found too few trustworthy sources: a valid verdict is held for a person (never invented). */
export const MIN_SOURCE_AVAILABILITY = 0.25;

export type ChecksInput = {
  scores: JudgedScores;
  searchIntent: string;
  overlapPath: string;
  /** The open topic it repeats, when it does. */
  duplicateOf: { id: string; title: string } | null;
  /** KAN-160 (D-385): the article, open topic or calendar entry that asks the same (lib/editorial/intent.ts), if any. */
  intentOverlap?: { outcome: "update_existing" | "merge" | "kept"; target: { kind: "article" | "topic" | "calendar"; title: string; path: string | null }; reason: string } | null;
  searchConsole: OpportunityInput["searchConsole"];
  demand: OpportunityFactorValue;
  emerging: boolean;
  timeSensitive: boolean;
  evidenceCount: number;
};

const byScore = (key: ValidationCheckKey, v: number | null, what: string, pass = 0.5, fail = 0.3): TopicCheck => ({
  key,
  label: VALIDATION_CHECK_LABELS[key],
  result: v === null ? "unavailable" : v >= pass ? "pass" : v < fail ? "fail" : "warning",
  detail: v === null ? `The strategist gave no ${what} score.` : `Strategist: ${what} ${pct(v)}.`,
});

/** The twelve checks of one validated topic (pure). Advisory, except duplicates, cannibalization and sources (see D-343). */
export function validationChecks(i: ChecksInput): TopicCheck[] {
  const s = i.scores;
  const sc = i.searchConsole;
  const check = (key: ValidationCheckKey, result: CheckResult, detail: string): TopicCheck => ({ key, label: VALIDATION_CHECK_LABELS[key], result, detail });
  const intent = i.searchIntent.trim();
  const intentScore = unit(s.search_intent);
  const sources = unit(s.source_availability);
  return [
    byScore("niche", unit(s.relevance), "site relevance"),
    byScore("audience", unit(s.audience_relevance), "audience relevance"),
    intent || intentScore !== null
      ? check("search_intent", intentScore === null || intentScore >= 0.5 ? "pass" : "warning", `${intent ? `${intent[0]!.toUpperCase()}${intent.slice(1)} intent` : "Intent not named"}${intentScore === null ? "" : `; the strategist rates the match ${pct(intentScore)}`}.`)
      : check("search_intent", "unavailable", "The strategist named no search intent."),
    i.intentOverlap?.target.kind === "article"
      ? check("existing_articles", i.intentOverlap.outcome === "kept" ? "warning" : "fail", i.intentOverlap.reason.slice(0, 600))
      : i.overlapPath.trim()
      ? check("existing_articles", "warning", `The strategist found that ${i.overlapPath.trim().slice(0, 200)} already covers part of it.`)
      : check("existing_articles", "pass", "The strategist found no article of yours that covers it."),
    i.duplicateOf
      ? check("duplicates", "fail", `It repeats the open topic “${i.duplicateOf.title.slice(0, 160)}”.`)
      : i.intentOverlap && i.intentOverlap.target.kind !== "article"
        ? check("duplicates", i.intentOverlap.outcome === "kept" ? "warning" : "fail", i.intentOverlap.reason.slice(0, 600))
        : check("duplicates", "pass", "It repeats no open topic."),
    !sc.synced
      ? check("cannibalization", "unavailable", "Search Console has not synced yet.")
      : sc.ranking >= 2
        ? check("cannibalization", "fail", `${sc.ranking} of your articles already rank in the top 20 for its queries.`)
        : sc.ranking === 1
          ? check("cannibalization", "warning", "One of your articles already ranks in the top 20 for its queries: a new one would compete with it.")
          : check("cannibalization", "pass", "None of your articles ranks in the top 20 for its queries."),
    i.demand.value !== null
      ? check("search_demand", i.demand.value > 0 ? "pass" : "warning", i.demand.value > 0 ? `Measured: ${i.demand.basis}.` : `Measured as none: ${i.demand.basis}.`)
      : check("search_demand", "unavailable", i.emerging || i.timeSensitive ? "Not measured yet: an emerging topic has no search history, and that is not held against it." : "Not measured: no search volume and no Search Console impressions."),
    i.timeSensitive ? check("freshness", "pass", "Time-sensitive news: written while it is new.") : byScore("freshness", unit(s.freshness), "freshness"),
    byScore("technical_relevance", unit(s.technical_relevance) ?? unit(s.relevance), unit(s.technical_relevance) !== null ? "technical relevance" : "site relevance (no technical relevance score)"),
    byScore("originality", mean([unit(s.originality), unit(s.evidence_potential)]), "originality"),
    sources === null
      ? check("trustworthy_sources", i.evidenceCount > 0 ? "pass" : "unavailable", i.evidenceCount > 0 ? `${i.evidenceCount} source${i.evidenceCount === 1 ? "" : "s"} cited.` : "The strategist rated no sources and cited none.")
      : check("trustworthy_sources", sources < MIN_SOURCE_AVAILABILITY ? "fail" : sources < 0.5 ? "warning" : "pass", `Strategist: trustworthy sources ${pct(sources)}; ${i.evidenceCount} cited.`),
    byScore("practical_value", unit(s.practical_value), "practical value"),
  ];
}

// --- Emerging topics --------------------------------------------------------------------------------------------------

/** Discovery sources that see a topic while it is new (X and news), not from search history. */
const TREND_KINDS = new Set(["x_trend", "x_search", "news"]);
export const EMERGING_DAYS = 30;

/**
 * An emerging technical topic: first seen in the last EMERGING_DAYS and found by a trend source (X, news) or carrying a
 * trend signal. Search history cannot exist yet, so missing demand data is never held against it (D-343).
 */
export function isEmerging(t: { firstSeenAt: string | Date | null; sources?: { kind?: string }[]; signals?: Record<string, unknown> | null }, now: Date): boolean {
  const first = t.firstSeenAt ? new Date(t.firstSeenAt).getTime() : NaN;
  if (!Number.isFinite(first) || now.getTime() - first > EMERGING_DAYS * 86_400_000) return false;
  const s = t.signals ?? {};
  return (t.sources ?? []).some((x) => TREND_KINDS.has(String(x?.kind ?? ""))) || ["x_velocity", "x_trend_rank", "news_source_count", "news_burst"].some((k) => num(s[k]) !== null);
}

// --- Reading a stored assessment --------------------------------------------------------------------------------------

/** What validation recorded about a topic (seo_topic_candidates.validation.record), as people read it. */
export type TopicRecord = {
  originalTitle: string;
  improvedTitle: string | null;
  primaryKeyword: string | null;
  secondaryKeywords: string[];
  suggestedCategory: string | null;
  searchIntent: string | null;
  targetAudience: string | null;
  articleAngle: string | null;
  recommendedContentType: string | null;
};

/** A person's decision on a topic, with why (D-343): kept on the topic and in the audit log. */
export type EditorDecision = { action: "override" | "reject"; by: string; at: string; reason: string; from: { status: string; validationStatus: string; outcome: TopicOutcome } };

export type TopicAssessment = {
  outcome: TopicOutcome;
  record: TopicRecord | null;
  factors: OpportunityFactors | null;
  /** The score under the weights passed in (the owner's current ones), null when the topic has no stored factors. */
  opportunity: OpportunityScore | null;
  checks: TopicCheck[];
  emerging: boolean;
  editorDecision: EditorDecision | null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A topic's stored assessment, read defensively (older topics have none of it), scored with the given weights. Pure. */
export function topicAssessmentOf(t: { status: string; validationStatus: string; validation: unknown }, weights: OpportunityWeights = DEFAULT_OPPORTUNITY_WEIGHTS): TopicAssessment {
  const v = (t.validation && typeof t.validation === "object" ? t.validation : {}) as Record<string, unknown>;
  const r = (v.record && typeof v.record === "object" ? v.record : null) as Record<string, unknown> | null;
  const record: TopicRecord | null = r
    ? {
        originalTitle: str(r.originalTitle) ?? "",
        improvedTitle: str(r.improvedTitle),
        primaryKeyword: str(r.primaryKeyword),
        secondaryKeywords: Array.isArray(r.secondaryKeywords) ? r.secondaryKeywords.filter((k): k is string => typeof k === "string" && k.trim() !== "").slice(0, 10) : [],
        suggestedCategory: str(r.suggestedCategory),
        searchIntent: str(r.searchIntent),
        targetAudience: str(r.targetAudience),
        articleAngle: str(r.articleAngle),
        recommendedContentType: str(r.recommendedContentType),
      }
    : null;
  const factors = factorsOf(v.opportunity);
  const checks = Array.isArray(v.topicChecks)
    ? (v.topicChecks as Record<string, unknown>[]).flatMap((c): TopicCheck[] => {
        const key = c?.key as ValidationCheckKey;
        const result = c?.result as CheckResult;
        if (!VALIDATION_CHECKS.includes(key) || !["pass", "warning", "fail", "unavailable"].includes(result)) return [];
        return [{ key, label: VALIDATION_CHECK_LABELS[key], result, detail: String(c.detail ?? "").slice(0, 600) }];
      })
    : [];
  const d = (v.editorDecision && typeof v.editorDecision === "object" ? v.editorDecision : null) as EditorDecision | null;
  return {
    outcome: topicOutcome({ status: t.status, validationStatus: t.validationStatus, validation: v as { decision?: string; mergedInto?: unknown } }),
    record,
    factors,
    opportunity: factors ? scoreOpportunity(factors, weights) : null,
    checks,
    emerging: v.emerging === true,
    editorDecision: d && (d.action === "override" || d.action === "reject") && typeof d.by === "string" ? d : null,
  };
}
