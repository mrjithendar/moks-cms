import { z } from "zod";

/** Research checks' settings (D-152, D-179, D-189), with no server dependencies so the settings form can use them. */
const optionalInt = z.union([z.number().int().min(1).max(20), z.null()]);
/** The researcher's output limit: the agent's own until the owner changes it, within what crewconfig allows an agent. */
export const RESEARCHER_MAX_TOKENS_DEFAULT = 8192;
export const RESEARCHER_MAX_TOKENS_MIN = 256;
export const RESEARCHER_MAX_TOKENS_MAX = 64_000;
export const researchSettingsSchema = z.object({
  minSources: optionalInt,
  minSourcesNews: optionalInt,
  researchFlows: z.boolean(),
  researcherMaxTokens: z.number().int().min(RESEARCHER_MAX_TOKENS_MIN).max(RESEARCHER_MAX_TOKENS_MAX),
});
export type ResearchSettings = z.infer<typeof researchSettingsSchema>;
export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = { minSources: null, minSourcesNews: null, researchFlows: false, researcherMaxTokens: RESEARCHER_MAX_TOKENS_DEFAULT };

