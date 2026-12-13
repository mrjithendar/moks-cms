import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { CallbackError } from "../seo-agent/callbacks";
import { DEFAULT_RANKING_SETTINGS, rankingSettingsSchema, type RankingSettings, type TopicModel } from "./ranking-policy";

/**
 * Topic ranking settings and a person's decisions on topics. The ranking itself is schedule_topic_flow's (D-178:
 * deterministic Python with fixed weights, seo-agent app/topic_ranking.py); it stores each topic's score, factors and
 * explanation through lib/editorial/topic-flows.ts.
 */
export const RANKING_SETTINGS_KEY = "editorial_ranking";

function merge(raw: unknown): RankingSettings {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<RankingSettings>;
  // Keys older settings had (weights, intents, minimum score, the topic model switch) are dropped by the schema.
  const merged = {
    ...DEFAULT_RANKING_SETTINGS,
    ...v,
    categories: { ...DEFAULT_RANKING_SETTINGS.categories, ...(v.categories ?? {}) },
    selection: { ...DEFAULT_RANKING_SETTINGS.selection, ...(v.selection ?? {}) },
  };
  const parsed = rankingSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : { ...DEFAULT_RANKING_SETTINGS };
}

export async function getRankingSettings(): Promise<RankingSettings> {
  const db = await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, RANKING_SETTINGS_KEY));
  return merge(row?.value);
}

export class RankingSettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveRankingSettings(raw: unknown, actorId: string | null) {
  const parsed = rankingSettingsSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new RankingSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const before = await getRankingSettings();
  const after = parsed.data;
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: RANKING_SETTINGS_KEY, value: after, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: after, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after };
}

/** The active topic model (trained and evaluated by the SEO feedback loop), or null. Shown, never used to rank. */
export async function activeTopicModel(db?: Db): Promise<TopicModel | null> {
  db ??= await getDb();
  const [m] = rowsOf<{ version: number; coefficients: TopicModel["coefficients"]; intercept: number; means: TopicModel["means"]; metrics: Record<string, number>; n_samples: number }>(
    await db.execute(sql`select version, coefficients, intercept, means, metrics, n_samples from seo_topic_models where active limit 1`),
  ).map((r) => r);
  return m ? { version: Number(m.version), coefficients: m.coefficients, intercept: Number(m.intercept), means: m.means ?? {}, metrics: m.metrics ?? {}, nSamples: Number(m.n_samples) } : null;
}

/**
 * A person rejects an open topic (with a reason), or puts a rejected or routed one back: new, to be validated again by
 * validate_calendar_topic_flow. A scheduled topic whose calendar item was deleted ("Removed") can be put back too
 * (KAN-104): before, only Delete was offered, and discovery kept merging new sightings into a topic nothing could plan.
 * Its calendar link is cleared, so scheduling it again makes a new calendar item.
 */
export async function decideTopic(id: string, decision: "reject" | "restore", reason: string, actor: { id: string | null; label: string }): Promise<void> {
  const db = await getDb();
  const done = rowsOf<{ id: string }>(
    decision === "reject"
      ? await db.execute(sql`
          update seo_topic_candidates set status = 'rejected', decided_at = now(), validation_claimed_by = null, schedule_claimed_by = null,
            explanation = ${`Rejected by ${actor.label}${reason ? `: ${reason}` : "."}`}, updated_at = now()
          where id = ${id} and status = 'new' returning id`)
      : await db.execute(sql`
          update seo_topic_candidates t set status = 'new', validation_status = 'new', validation_attempts = 0, validation_error = null, decided_at = null, selected_by = null,
            calendar_id = case when t.status = 'scheduled' then null else t.calendar_id end, scheduled_for = case when t.status = 'scheduled' then null else t.scheduled_for end, updated_at = now()
          where t.id = ${id} and (t.status in ('rejected', 'routed') or (t.status = 'scheduled' and not exists (
            select 1 from seo_editorial_calendar c where c.id = t.calendar_id and c.status <> 'dropped' and coalesce(c.pipeline_state, '') <> 'cancelled'))) returning id`),
  );
  if (!done.length) throw new CallbackError("That topic cannot change this way now.", 409, "conflict");
  await audit({ id: actor.id, label: actor.label }, `editorial.topic.${decision}`, id, { reason: reason || null });
}
