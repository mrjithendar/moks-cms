import { runtimeEnv } from "@/lib/runtime-env";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema, type Db } from "@/db";

/**
 * KAN-223 (D-428): settings of measured AI visibility, one JSON document in the `setting` table (key "seo_ai_geo"),
 * merged over the defaults. Rollback switches:
 * - collection per assistant: the existing switches (Settings → AI & drafts → AI visibility) and, in the deployment,
 *   SEO_AI_VISIBILITY_DISABLED_PROVIDERS=chatgpt,gemini (wins over the settings; ai-visibility.ts providerReadiness);
 * - `recommendationsPaused` (or SEO_AI_GEO_RECOMMENDATIONS_PAUSED=on, which wins): no suggestion is made or refreshed;
 *   suggestions already in the review queue and their decisions stay.
 * Observations, query set versions and budget decisions are kept whatever is switched off.
 */
export const SETTING_KEY = "seo_ai_geo";

const ambiguousName = z.object({ name: z.string().trim().min(2).max(60), context: z.array(z.string().trim().min(2).max(60)).min(1).max(10) });

export const geoSettingsSchema = z.object({
  /** Names shared with other people or products: they count as a mention only with one of their context terms. */
  ambiguousNames: z.array(ambiguousName).max(20),
  /** Days of observations a suggestion looks at. */
  windowDays: z.coerce.number().int().min(7).max(365),
  /** Answered observations of a query needed before any suggestion. */
  minSamples: z.coerce.number().int().min(2).max(100),
  /** Suggestions made per run at most. */
  maxSuggestions: z.coerce.number().int().min(1).max(200),
  recommendationsPaused: z.boolean(),
});
export type GeoSettings = z.infer<typeof geoSettingsSchema> & { pausedBy: "setting" | "environment" | null; updatedAt: string | null; updatedBy: string | null };

export const DEFAULT_GEO_SETTINGS: z.infer<typeof geoSettingsSchema> = { ambiguousNames: [], windowDays: 56, minSamples: 3, maxSuggestions: 20, recommendationsPaused: false };

const on = (v: string | undefined) => /^(1|true|on|yes)$/i.test((v ?? "").trim());
export const envRecommendationsPaused = (env: Record<string, string | undefined> = process.env) => on(env.SEO_AI_GEO_RECOMMENDATIONS_PAUSED);

export async function getGeoSettings(db: Db, given?: Record<string, string | undefined>): Promise<GeoSettings> {
  const env = await runtimeEnv(given);
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, SETTING_KEY));
  // A stored value that no longer validates falls back to its default, field by field.
  const stored = (row?.value && typeof row.value === "object" ? row.value : {}) as Record<string, unknown>;
  const merged = { ...DEFAULT_GEO_SETTINGS } as Record<string, unknown>;
  for (const [k, v] of Object.entries(stored)) {
    const field = geoSettingsSchema.shape[k as keyof typeof geoSettingsSchema.shape];
    if (field && field.safeParse(v).success) merged[k] = field.parse(v);
  }
  const s = merged as z.infer<typeof geoSettingsSchema>;
  const envPaused = envRecommendationsPaused(env);
  return {
    ...s,
    recommendationsPaused: envPaused || s.recommendationsPaused,
    pausedBy: envPaused ? "environment" : s.recommendationsPaused ? "setting" : null,
    updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export const geoSettingsPatch = geoSettingsSchema.partial().strict().refine((p) => Object.keys(p).length > 0, "Nothing to change.");

export async function updateGeoSettings(db: Db, by: string, patch: z.infer<typeof geoSettingsPatch>, now = new Date()) {
  const before = await getGeoSettings(db, {});
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, SETTING_KEY));
  const next = { ...((row?.value as Record<string, unknown> | undefined) ?? {}), ...patch };
  await db
    .insert(schema.setting)
    .values({ key: SETTING_KEY, value: next, updatedBy: by, updatedAt: now })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: by, updatedAt: now } });
  return { before, after: await getGeoSettings(db, {}) };
}
