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
export const researchSettingsSchema = z.object({
  minSources: optionalInt,
  minSourcesNews: optionalInt,
  researcherMaxTokens: z.number().int().min(RESEARCHER_MAX_TOKENS_MIN).max(RESEARCHER_MAX_TOKENS_MAX),
  /** D-191: the researcher may search Google (DataForSEO SERP) and read the results; only official sources count. */
  webSearch: z.boolean(),
  /** D-191: the most web searches one research may make; null = no cap beyond the DataForSEO monthly budget. */
  webSearchMaxPerRun: z.union([z.number().int().min(1).max(WEB_SEARCHES_MAX), z.null()]),
});
export type ResearchSettings = z.infer<typeof researchSettingsSchema>;
export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = { minSources: null, minSourcesNews: null, researcherMaxTokens: RESEARCHER_MAX_TOKENS_DEFAULT, webSearch: false, webSearchMaxPerRun: null };

