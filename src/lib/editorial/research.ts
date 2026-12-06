import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";

/**
 * Research checks (D-152; Editorial calendar → Settings → Research checks): how many independent sources the
 * Editorial crew's research must have read before it writes. Sent to the agent in the calendar brief
 * (`researchRules`); the gate is seo-agent app/crews/research_gate.py. Both start empty: no minimum for evergreen
 * articles (as before), and at least one source for time-sensitive news, which is never written from nothing.
 *
 * `researchFlows` (D-179) picks how calendar articles are drafted. Off (the default): new_article_flow and the
 * Editorial crew, as before. On: content_research_agent_flow stores a research brief, draft_topic_flow has the Content
 * Writer write from it, and add_images_to_draft_flow makes and records the images. The same minimums apply to the
 * brief. Switching it off again is the rollback: the next draft goes the old way.
 */
export const RESEARCH_SETTINGS_KEY = "editorial_research";

const optionalInt = z.union([z.number().int().min(1).max(20), z.null()]);
export const researchSettingsSchema = z.object({ minSources: optionalInt, minSourcesNews: optionalInt, researchFlows: z.boolean() });
export type ResearchSettings = z.infer<typeof researchSettingsSchema>;
export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = { minSources: null, minSourcesNews: null, researchFlows: false };

export async function getResearchSettings(): Promise<ResearchSettings> {
  const db = await getDb();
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

/** The reason the agent sends when the research gate stopped the crew (seo-agent new_article.py research_failed). */
export const RESEARCH_FAILED_PREFIX = "Research insufficient:";
