import { eq } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { DEFAULT_RESEARCH_SETTINGS, researchSettingsSchema, type ResearchSettings } from "./research-policy";

/**
 * Research checks (D-152; Editorial → Editorial Settings → Writing → Research → Research checks): how many independent sources an item's
 * research brief must rest on before it is written. Sent to the agent in the calendar brief (`researchRules`); the
 * gate is the web app's (research-briefs.ts). Both start empty: no minimum for evergreen articles, and at least one
 * source for time-sensitive news, which is never written from nothing.
 *
 * Every calendar article is drafted research first (D-179; the only path since D-197): content_research_agent_flow
 * stores a research brief, draft_topic_flow has the Content Writer write from it, and add_images_to_draft_flow makes
 * and records the images. The `researchFlows` switch that chose between this and new_article_flow is gone; an old
 * stored value is ignored.
 *
 * `researcherMaxTokens` (D-189) is the Editorial Researcher's output limit in content_research_agent_flow: the most
 * tokens its research brief may take. It starts at 8,192, the limit the agent always had (seo-agent
 * app/agents/catalogue.py); the range is the one crewconfig allows an agent (seo-agent app/crews/config.py). The
 * researcher is told the limit and asked for a brief that fits; an answer cut off at it still fails the research.
 */
/*
 * `webSearch` (D-191, off by default) lets the Editorial Researcher in content_research_agent_flow search Google through
 * DataForSEO and read the results (web-research.ts); only official sources found that way count towards the minimums.
 * `webSearchMaxPerRun` caps the searches of one research; empty = no cap beyond the DataForSEO monthly budget.
 */
export const RESEARCH_SETTINGS_KEY = "editorial_research";

export { CREDIBILITY_WEIGHTS_DEFAULT, DEFAULT_RESEARCH_SETTINGS, MIN_CREDIBILITY_DEFAULT, RESEARCHER_MAX_TOKENS_DEFAULT, RESEARCHER_MAX_TOKENS_MAX, RESEARCHER_MAX_TOKENS_MIN, researchSettingsSchema, WEB_SEARCHES_MAX, type ResearchSettings } from "./research-policy";

export async function getResearchSettings(db?: Db): Promise<ResearchSettings> {
  db ??= await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, RESEARCH_SETTINGS_KEY));
  const parsed = researchSettingsSchema.safeParse({ ...DEFAULT_RESEARCH_SETTINGS, ...((row?.value as object | undefined) ?? {}) });
  return parsed.success ? parsed.data : DEFAULT_RESEARCH_SETTINGS;
}

export class ResearchSettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveResearchSettings(raw: unknown, actorId: string | null) {
  // A save that leaves a field out (an older admin page without the switch, or one card saving only its own field)
  // keeps that field as it was.
  const before = await getResearchSettings();
  const parsed = researchSettingsSchema.safeParse({ ...before, ...((raw as object | null) ?? {}) });
  if (!parsed.success) throw new ResearchSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: RESEARCH_SETTINGS_KEY, value: parsed.data, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: parsed.data, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after: parsed.data };
}

/** The reason the agent sends when the research was not enough to write from (seo-agent content_research.py stopped). */
export const RESEARCH_FAILED_PREFIX = "Research insufficient:";
