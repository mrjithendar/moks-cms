import { z } from "zod";

/**
 * Topic ranking (D-151, rewritten by D-178), with no server dependencies so the settings form can use them.
 *
 * schedule_topic_flow ranks valid topics with deterministic Python (seo-agent app/topic_ranking.py) and these fixed
 * weights, which come from the Phase 5 brief: they are not a setting. TOPIC_WEIGHTS mirrors the Python constant (a
 * test in the agent's suite compares them). What the owner still sets (Editorial → Editorial Settings → Discovery → Ranking and Scheduling → Topic ranking,
 * `setting` key "editorial_ranking"): which categories may be scheduled and their priority (the editorial priority
 * factor), a lower cap than five per run or "all valid topics" (D-189), spreading categories over days, and buying
 * keyword metrics for open topics.
 */
export const TOPIC_FACTORS = ["seo_opportunity", "trending_potential", "audience_relevance", "freshness", "search_intent", "editorial_priority"] as const;
export type TopicFactor = (typeof TOPIC_FACTORS)[number];

export const TOPIC_WEIGHTS: Record<TopicFactor, number> = {
  seo_opportunity: 0.25,
  trending_potential: 0.2,
  audience_relevance: 0.2,
  freshness: 0.15,
  search_intent: 0.1,
  editorial_priority: 0.1,
};

export const TOPIC_FACTOR_INFO: Record<TopicFactor, { label: string; help: string }> = {
  seo_opportunity: { label: "SEO opportunity", help: "Search Console impressions and DataForSEO search volume (easier keywords count more), on a log scale against the batch, averaged with the validator's SEO opportunity score." },
  trending_potential: { label: "Trending potential", help: "X post velocity and trend rank, how many news sources carry the story and how fast, averaged with the validator's trending score." },
  audience_relevance: { label: "Audience relevance", help: "The validator's audience relevance score (its relevance score when that is missing)." },
  freshness: { label: "Freshness", help: "Halves every 24 hours for news and every 14 days for evergreen topics, from when the topic was last seen." },
  search_intent: { label: "Search intent", help: "The validator's search intent score; DataForSEO's intent label adds certainty when known." },
  editorial_priority: { label: "Editorial priority", help: "Your priority for the topic's category (0–100), below. 0 when none is set." },
};

/** Topic ranking → At most per run → All valid topics (D-189); = ALL in seo-agent app/topic_ranking.py. */
export const ALL_VALID_TOPICS = "all";

export const rankingSettingsSchema = z.object({
  categories: z.object({
    /** Only topics in these categories are scheduled. Empty: any category. */
    allowed: z.array(z.string().regex(/^[a-z0-9-]{1,60}$/)).max(50),
    /** The owner's priority per category (0–100): the editorial priority factor. */
    priorities: z.record(z.string().regex(/^[a-z0-9-]{1,60}$/), z.number().min(0).max(100)),
  }),
  selection: z.object({
    /**
     * At most this many topics scheduled per run, never more than five. Empty: five. "all" (D-189): every valid topic in
     * an allowed category, with no per-run cap; the publishing settings (times, per day, per week, minimum gap) still
     * decide which get a slot, and the rest stay valid for a later run.
     */
    maxPerRun: z.union([z.number().int().min(1).max(100), z.literal(ALL_VALID_TOPICS), z.null()]),
  }),
  /** Buy DataForSEO volume and difficulty for open topics' keywords (within DataForSEO's monthly budget). */
  lookupKeywords: z.boolean(),
  /** Publication slots avoid two topics of the same category on one day, when another day fits. */
  spreadCategories: z.boolean(),
});
export type RankingSettings = z.infer<typeof rankingSettingsSchema>;

export const DEFAULT_RANKING_SETTINGS: RankingSettings = {
  categories: { allowed: [], priorities: {} },
  selection: { maxPerRun: null },
  lookupKeywords: false,
  spreadCategories: false,
};

/** A topic model trained on outcomes by the SEO feedback loop (D-156), over the ranking factors. Reported, not used to rank. */
export type TopicModel = { version: number; coefficients: Partial<Record<TopicFactor, number>>; intercept: number; means: Partial<Record<TopicFactor, number>>; metrics: Record<string, number>; nSamples: number };
