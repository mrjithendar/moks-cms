import { z } from "zod";
import { capacitySettingsSchema } from "./capacity-policy";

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

/**
 * Phase 05 (D-343): the opportunity score's factors and the owner's weights for them (Editorial Settings → Topic ranking →
 * Opportunity score). Whole percentages that add up to 100. The defaults are the Phase 05 brief's proposal. The scoring
 * itself is lib/editorial/opportunity.ts (deterministic, explained, and a factor without data is left out, never 0).
 */
export const OPPORTUNITY_FACTORS = ["search_demand", "topical_relevance", "content_gap", "ranking_opportunity", "trending_signals", "business_value", "original_evidence"] as const;
export type OpportunityFactor = (typeof OPPORTUNITY_FACTORS)[number];
export type OpportunityWeights = Record<OpportunityFactor, number>;

export const DEFAULT_OPPORTUNITY_WEIGHTS: OpportunityWeights = {
  search_demand: 20,
  topical_relevance: 20,
  content_gap: 20,
  ranking_opportunity: 15,
  trending_signals: 10,
  business_value: 10,
  original_evidence: 5,
};

export const OPPORTUNITY_FACTOR_INFO: Record<OpportunityFactor, { label: string; help: string }> = {
  search_demand: { label: "Search demand", help: "Measured only: DataForSEO monthly search volume and your Search Console impressions for the topic's queries (28 days), on a fixed log scale. No data: left out, not 0." },
  topical_relevance: { label: "Topical relevance", help: "The Editorial Strategist's judgement of how well the topic fits your site and its readers (relevance and audience relevance)." },
  content_gap: { label: "Content gap", help: "1 when none of your articles covers or ranks for it; lower when one already overlaps (the strategist's overlap check) or ranks for its query in Search Console, lowest when several compete." },
  ranking_opportunity: { label: "Ranking opportunity", help: "How winnable the query is: DataForSEO keyword difficulty (easier is higher) and your pages' best Search Console position (positions 4–20 are closest to a gain); the strategist's SEO opportunity when neither is known." },
  trending_signals: { label: "Trending signals", help: "X post velocity and trend rank, how many news sources carry the story and how fast, and the strategist's trending score. No signal source: left out, not 0." },
  business_value: { label: "Business value", help: "Your priority for the topic's category (0–100, under Categories below). A category without a priority: left out, not 0." },
  original_evidence: { label: "Original evidence potential", help: "The strategist's judgement of originality and of how far the author can add first-hand evidence (a lab, a measurement, real configuration)." },
};

export const opportunityWeightsSchema = z
  .object(Object.fromEntries(OPPORTUNITY_FACTORS.map((f) => [f, z.number().int().min(0).max(100)])) as Record<OpportunityFactor, z.ZodNumber>)
  .refine((w) => OPPORTUNITY_FACTORS.reduce((n, f) => n + w[f], 0) === 100, { message: "The opportunity weights must add up to 100." });

/** The owner's weights, or the defaults when none are saved. */
export const opportunityWeightsOf = (s: { opportunityWeights?: OpportunityWeights | null } | null | undefined): OpportunityWeights => {
  const p = opportunityWeightsSchema.safeParse(s?.opportunityWeights);
  return p.success ? (p.data as OpportunityWeights) : { ...DEFAULT_OPPORTUNITY_WEIGHTS };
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
  /** Phase 05 (D-343): the opportunity score's weights. Absent: the defaults (older saved settings have none). */
  opportunityWeights: opportunityWeightsSchema.optional(),
  /** KAN-166 (D-387): capacity limits for scheduling. Absent: the defaults (capacity-policy.ts). */
  capacity: capacitySettingsSchema.optional(),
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
