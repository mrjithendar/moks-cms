import { z } from "zod";

/**
 * Topic ranking settings (D-151), with no server dependencies so the settings form can use them. Stored in the
 * `setting` table (key "editorial_ranking") by ranking.ts; Settings → Editorial calendar → Topic ranking.
 *
 * Nothing is decided for the owner: every weight starts empty (that factor is not used), the minimum score starts empty
 * (nothing is selected automatically: topics are only ranked, a person selects), and so do the caps and priorities.
 */
export const FACTORS = [
  "searchVolume",
  "keywordDifficulty",
  "intentFit",
  "trendVelocity",
  "socialEngagement",
  "topicRelevance",
  "contentGap",
  "historicalPerformance",
  "freshness",
  "competition",
  "evergreen",
  "categoryPriority",
] as const;
export type Factor = (typeof FACTORS)[number];

export const FACTOR_INFO: Record<Factor, { label: string; help: string }> = {
  searchVolume: { label: "Search volume", help: "Monthly searches of the topic's keywords (DataForSEO), on a log scale against the batch's largest." },
  keywordDifficulty: { label: "Keyword difficulty", help: "1 − difficulty/100 (DataForSEO): easier keywords score higher." },
  intentFit: { label: "Search intent fits", help: "1 when the topic's intent is one you list below, else 0." },
  trendVelocity: { label: "Trend velocity", help: "How fast it grows: X posts today against the usual day, or news sources in the last 12 hours against the 24 before; log scale against the batch." },
  socialEngagement: { label: "Social engagement", help: "X likes, reposts, replies and quotes of the sampled posts, plus trend post counts; log scale against the batch." },
  topicRelevance: { label: "Topic relevance", help: "1 when it matches one of the site's topics or editorial themes, else how close it is to the site's articles." },
  contentGap: { label: "Content gap", help: "1 when no article on the site covers it (or Search Console shows unanswered demand), 0 when one does." },
  historicalPerformance: { label: "Historical performance", help: "Search Console clicks per article of its category over the last 28 days, against the best category." },
  freshness: { label: "Freshness", help: "How recently the story first appeared, newest of the batch = 1." },
  competition: { label: "Competition", help: "1 − Google Ads competition (DataForSEO): less competition scores higher." },
  evergreen: { label: "Evergreen potential", help: "How steady the keyword's monthly searches are over the last year (1 − variation)." },
  categoryPriority: { label: "Category priority", help: "Your priority for the topic's category, below (0–100)." },
};

/** Intents a topic may have: the rules' labels and DataForSEO's. */
export const INTENT_OPTIONS = ["how-to", "explainer", "comparison", "troubleshooting", "reference", "informational", "commercial", "navigational", "transactional"] as const;

const weight = z.union([z.number().min(0).max(100), z.null()]);

export const rankingSettingsSchema = z.object({
  weights: z.object(Object.fromEntries(FACTORS.map((f) => [f, weight])) as Record<Factor, typeof weight>),
  /** Intents that count for `intentFit`. Empty: the factor is not used. */
  intents: z.array(z.enum(INTENT_OPTIONS)).max(INTENT_OPTIONS.length),
  categories: z.object({
    /** Only topics in these categories are selected. Empty: any category. */
    allowed: z.array(z.string().regex(/^[a-z0-9-]{1,60}$/)).max(50),
    /** The owner's priority per category (0–100), for `categoryPriority`. */
    priorities: z.record(z.string().regex(/^[a-z0-9-]{1,60}$/), z.number().min(0).max(100)),
  }),
  selection: z.object({
    /** Topics at or above this score (0–1) are selected. Empty: nothing is selected automatically. */
    minScore: z.union([z.number().min(0).max(1), z.null()]),
    /** At most this many topics selected per run. Empty: no cap. */
    maxPerRun: z.union([z.number().int().min(1).max(100), z.null()]),
    /** Run selection (score, plan, calendar entries) at the end of every discovery run. */
    afterDiscovery: z.boolean(),
  }),
  /** Score with the trained topic model when one is active and passed its evaluation (else the weights). */
  useModel: z.boolean(),
  /** Buy DataForSEO volume and difficulty for shortlisted topics without data (within DataForSEO's monthly budget). */
  lookupKeywords: z.boolean(),
  /** Proposed publication times avoid two topics of the same category on one day, when another day fits. */
  spreadCategories: z.boolean(),
});
export type RankingSettings = z.infer<typeof rankingSettingsSchema>;

export const DEFAULT_RANKING_SETTINGS: RankingSettings = {
  weights: Object.fromEntries(FACTORS.map((f) => [f, null])) as Record<Factor, number | null>,
  intents: [],
  categories: { allowed: [], priorities: {} },
  selection: { minScore: null, maxPerRun: null, afterDiscovery: false },
  useModel: false,
  lookupKeywords: false,
  spreadCategories: false,
};

/** A topic model trained on outcomes (D-151 scoring path; trained by the SEO feedback loop). */
export type TopicModel = { version: number; coefficients: Partial<Record<Factor, number>>; intercept: number; means: Partial<Record<Factor, number>>; metrics: Record<string, number>; nSamples: number };
