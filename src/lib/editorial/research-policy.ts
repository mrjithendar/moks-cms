import { z } from "zod";

/** Research checks' settings (D-152, D-179, D-189, D-191), with no server dependencies so the settings form can use them.
 * D-197 removed `researchFlows`: research first is the only drafting path. An old stored value is dropped on read
 * (z.object strips keys it does not know) and is gone after the next save. */
const optionalInt = z.union([z.number().int().min(1).max(20), z.null()]);
/** The researcher's output limit: the agent's own until the owner changes it, within what crewconfig allows an agent. */
export const RESEARCHER_MAX_TOKENS_DEFAULT = 8192;
export const RESEARCHER_MAX_TOKENS_MIN = 256;
export const RESEARCHER_MAX_TOKENS_MAX = 64_000;
/** The highest searches-per-research cap the form accepts (a bound on the field, not a default). */
export const WEB_SEARCHES_MAX = 100;
/**
 * KAN-172 (D-379): each cited source gets a credibility score from 0 to 100 (seo-agent app/research_evidence.py
 * `credibility`), the weighted sum of six factors. A claim in an AI draft whose only support comes from sources below
 * `minCredibility` is not verified (quality/claims.ts). The weights must cover every factor and add up to 100; null
 * keeps the defaults below.
 */
export const CREDIBILITY_FACTORS = ["tier", "domain", "version", "freshness", "retrieval", "corroboration"] as const;
export type CredibilityFactor = (typeof CREDIBILITY_FACTORS)[number];
export const CREDIBILITY_WEIGHTS_DEFAULT: Record<CredibilityFactor, number> = { tier: 30, domain: 10, version: 10, freshness: 10, retrieval: 30, corroboration: 10 };
export const MIN_CREDIBILITY_DEFAULT = 60;
const credibilityWeightsSchema = z
  .object(Object.fromEntries(CREDIBILITY_FACTORS.map((f) => [f, z.number().min(0).max(100)])) as Record<CredibilityFactor, z.ZodNumber>)
  .refine((w) => Math.abs(Object.values(w).reduce((a, b) => a + b, 0) - 100) < 0.01, { message: "The credibility weights must add up to 100." });
export const researchSettingsSchema = z.object({
  minSources: optionalInt,
  minSourcesNews: optionalInt,
  researcherMaxTokens: z.number().int().min(RESEARCHER_MAX_TOKENS_MIN).max(RESEARCHER_MAX_TOKENS_MAX),
  /** D-191: the researcher may search Google (DataForSEO SERP) and read the results; only official sources count. */
  webSearch: z.boolean(),
  /** D-191: the most web searches one research may make; null = no cap beyond the DataForSEO monthly budget. */
  webSearchMaxPerRun: z.union([z.number().int().min(1).max(WEB_SEARCHES_MAX), z.null()]),
  /** KAN-172: the lowest source credibility score that can back a claim in an AI draft (0 = no minimum). */
  minCredibility: z.number().int().min(0).max(100),
  /** KAN-172: the factor weights; null = CREDIBILITY_WEIGHTS_DEFAULT. */
  credibilityWeights: z.union([credibilityWeightsSchema, z.null()]),
});
export type ResearchSettings = z.infer<typeof researchSettingsSchema>;
export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = { minSources: null, minSourcesNews: null, researcherMaxTokens: RESEARCHER_MAX_TOKENS_DEFAULT, webSearch: false, webSearchMaxPerRun: null, minCredibility: MIN_CREDIBILITY_DEFAULT, credibilityWeights: null };

