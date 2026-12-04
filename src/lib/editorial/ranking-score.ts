import { FACTOR_INFO, FACTORS, type Factor, type RankingSettings, type TopicModel } from "./ranking-policy";

/**
 * Topic scoring (D-151), pure. Every factor is a number from 0 to 1, or null when the topic has no data for it; a
 * factor's weight is the owner's (null = not used). The score is the weighted mean of the factors that have both a
 * value and a weight, so a missing measurement never counts as a zero. With an active, evaluated topic model and
 * "use the model" on, the model's probability is the score and the weighted mean is kept beside it.
 */
export type KeywordMetrics = { query: string; searchVolume: number | null; keywordDifficulty: number | null; competition: number | null; mainIntent: string | null; monthly: number[] };

export type TopicInput = {
  title: string;
  keywords: string[];
  category: string | null;
  timeSensitive: boolean;
  signals: Record<string, unknown>;
  firstSeenAt: string;
  sourceKinds: string[];
};

export type TopicContext = {
  /** DataForSEO rows matching the topic's title or keywords. */
  metrics: KeywordMetrics[];
  /** The topic's intent (DataForSEO's, else the rules'). */
  intent: string | null;
  /** The topic matches one of the site's topics or editorial themes. */
  onTheme: boolean;
  /** 28-day Search Console clicks per article of the topic's category, and of the best category. */
  categoryClicks: number | null;
  bestCategoryClicks: number | null;
};

/** Batch-wide maxima and ages for the log and min-max scales. */
export type Batch = { maxVolume: number; maxVelocity: number; maxSocial: number; newest: number; oldest: number };

export type Factors = Record<Factor, number | null>;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const logScale = (v: number | null, max: number) => (v === null ? null : max > 0 ? clamp(Math.log1p(Math.max(0, v)) / Math.log1p(max)) : 0);

/** Raw velocity: the larger of X's day-over-usual ratio and the news cluster's burst. */
export function velocityOf(signals: Record<string, unknown>): number | null {
  const v = [num(signals.x_velocity), num(signals.news_burst)].filter((x): x is number => x !== null);
  return v.length ? Math.max(...v) : null;
}

/** Raw social interest: engagement of the sampled posts plus trend post counts. */
export function socialOf(signals: Record<string, unknown>): number | null {
  const parts = ["x_likes", "x_reposts", "x_replies", "x_quotes", "x_trend_posts"].map((k) => num(signals[k])).filter((x): x is number => x !== null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) : null;
}

export function volumeOf(metrics: KeywordMetrics[]): number | null {
  const v = metrics.map((m) => m.searchVolume).filter((x): x is number => x !== null);
  return v.length ? Math.max(...v) : null;
}

export function batchOf(inputs: { topic: TopicInput; ctx: TopicContext }[]): Batch {
  const ages = inputs.map((i) => Date.parse(i.topic.firstSeenAt)).filter((t) => Number.isFinite(t));
  return {
    maxVolume: Math.max(0, ...inputs.map((i) => volumeOf(i.ctx.metrics) ?? 0)),
    maxVelocity: Math.max(0, ...inputs.map((i) => velocityOf(i.topic.signals) ?? 0)),
    maxSocial: Math.max(0, ...inputs.map((i) => socialOf(i.topic.signals) ?? 0)),
    newest: ages.length ? Math.max(...ages) : 0,
    oldest: ages.length ? Math.min(...ages) : 0,
  };
}

/** Steadiness of monthly searches: 1 − coefficient of variation, with at least six months of data. */
export function evergreenOf(monthly: number[]): number | null {
  if (monthly.length < 6) return null;
  const mean = monthly.reduce((a, b) => a + b, 0) / monthly.length;
  if (mean <= 0) return 0;
  const sd = Math.sqrt(monthly.reduce((a, b) => a + (b - mean) ** 2, 0) / monthly.length);
  return clamp(1 - sd / mean);
}

export function computeFactors(t: TopicInput, ctx: TopicContext, batch: Batch, settings: RankingSettings): Factors {
  const best = [...ctx.metrics].sort((a, b) => (b.searchVolume ?? -1) - (a.searchVolume ?? -1))[0];
  const kd = ctx.metrics.map((m) => m.keywordDifficulty).filter((x): x is number => x !== null);
  const comp = ctx.metrics.map((m) => m.competition).filter((x): x is number => x !== null);
  const covered = t.signals.site_covered;
  const similarity = num(t.signals.site_similarity);
  const first = Date.parse(t.firstSeenAt);
  const priority = t.category ? settings.categories.priorities[t.category] : undefined;
  return {
    searchVolume: logScale(volumeOf(ctx.metrics), batch.maxVolume),
    keywordDifficulty: kd.length ? clamp(1 - Math.min(...kd) / 100) : null,
    intentFit: settings.intents.length && ctx.intent ? (settings.intents.includes(ctx.intent as (typeof settings.intents)[number]) ? 1 : 0) : null,
    trendVelocity: logScale(velocityOf(t.signals), batch.maxVelocity),
    socialEngagement: logScale(socialOf(t.signals), batch.maxSocial),
    topicRelevance: ctx.onTheme ? 1 : similarity !== null ? clamp(similarity) : null,
    contentGap: t.sourceKinds.includes("gsc_gap") ? 1 : covered === true ? 0 : covered === false ? 1 : null,
    historicalPerformance: ctx.categoryClicks !== null && ctx.bestCategoryClicks ? clamp(ctx.categoryClicks / ctx.bestCategoryClicks) : null,
    freshness: Number.isFinite(first) ? (batch.newest === batch.oldest ? 1 : clamp(1 - (batch.newest - first) / (batch.newest - batch.oldest))) : null,
    competition: comp.length ? clamp(1 - Math.min(...comp)) : null,
    evergreen: best ? evergreenOf(best.monthly) : null,
    categoryPriority: priority === undefined ? null : clamp(priority / 100),
  };
}

export type Score = {
  score: number | null;
  /** "weights" or "model v<N>". */
  method: string;
  weighted: number | null;
  contributions: { factor: Factor; value: number; weight: number; share: number }[];
  missing: Factor[];
  unweighted: Factor[];
};

/** The weighted mean of the factors with a value and a weight; null when none has both. */
export function weightedScore(f: Factors, weights: RankingSettings["weights"]): Omit<Score, "method" | "score"> {
  const used = FACTORS.filter((k) => f[k] !== null && weights[k] !== null && weights[k]! > 0);
  const total = used.reduce((a, k) => a + weights[k]!, 0);
  const weighted = total > 0 ? used.reduce((a, k) => a + f[k]! * weights[k]!, 0) / total : null;
  return {
    weighted: weighted === null ? null : Math.round(weighted * 1000) / 1000,
    contributions: used.map((k) => ({ factor: k, value: Math.round(f[k]! * 1000) / 1000, weight: weights[k]!, share: total ? Math.round(((f[k]! * weights[k]!) / total) * 1000) / 1000 : 0 })).sort((a, b) => b.share - a.share),
    missing: FACTORS.filter((k) => f[k] === null && weights[k] !== null),
    unweighted: FACTORS.filter((k) => weights[k] === null),
  };
}

/** The model's probability: logistic over the factors, a missing factor taking the training mean. */
export function modelScore(f: Factors, m: TopicModel): number {
  let z = m.intercept;
  for (const [k, c] of Object.entries(m.coefficients) as [Factor, number][]) z += c * (f[k] ?? m.means[k] ?? 0.5);
  return Math.round((1 / (1 + Math.exp(-z))) * 1000) / 1000;
}

export function scoreTopic(f: Factors, settings: RankingSettings, model: TopicModel | null): Score {
  const w = weightedScore(f, settings.weights);
  if (settings.useModel && model) return { ...w, score: modelScore(f, model), method: `model v${model.version}` };
  return { ...w, score: w.weighted, method: "weights" };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** One plain sentence: what drove the score, what was missing, and the decision's reason when there is one. */
export function explain(s: Score, decision?: string): string {
  if (s.score === null) return `Not scored: no factor has both a weight and a value${s.unweighted.length === 12 ? " (set the weights in Settings → Editorial calendar → Topic ranking)" : ""}.${decision ? ` ${decision}` : ""}`;
  const top = s.contributions.slice(0, 3).map((c) => `${FACTOR_INFO[c.factor].label.toLowerCase()} ${pct(c.value)}`).join(", ");
  const missing = s.missing.length ? ` No data for ${s.missing.map((m) => FACTOR_INFO[m].label.toLowerCase()).join(", ")}.` : "";
  const via = s.method === "weights" ? "" : ` Scored by the topic ${s.method}${s.weighted !== null ? ` (weights alone: ${pct(s.weighted)})` : ""}.`;
  return `Score ${pct(s.score)}${top ? `, mostly ${top}` : ""}.${missing}${via}${decision ? ` ${decision}` : ""}`;
}
