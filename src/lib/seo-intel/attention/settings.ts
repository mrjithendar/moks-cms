import { runtimeEnv } from "@/lib/runtime-env";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema, type Db } from "@/db";

/**
 * KAN-222 (D-427): settings of the attention scan, one JSON document in the `setting` table (key "seo_attention"),
 * merged over the defaults below. Two switches for the ticket's rollback:
 * - `paused` (or SEO_ATTENTION_PAUSED=on in the deployment, which wins): no new or refreshed suggestion is made, the
 *   recommendations job keeps the decay rule it had before (rules.ts decayRule), and every decision already taken
 *   stays as it is;
 * - "Reset thresholds" writes DEFAULT_THRESHOLDS back with their version, so scoring returns to the reviewed defaults.
 */
export const SETTING_KEY = "seo_attention";
/** Bumped whenever DEFAULT_THRESHOLDS change, so each scan records which set it used. */
export const DEFAULT_THRESHOLD_VERSION = "2026-12-17.1";

const n = (min: number, max: number) => z.coerce.number().min(min).max(max);
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

export const thresholdsSchema = z.object({
  /** Length of one comparable window, in days; whole weeks so every window holds each weekday equally often. */
  windowDays: int(7, 91).refine((v) => v % 7 === 0, "Use whole weeks (7, 14, 28, …)."),
  /** A loss is sustained when this many consecutive windows after the baseline window are all lower (not one dip). */
  sustainWindows: int(2, 6),
  /** How much lower than the baseline window each of them must be (0.3 = 30 %). */
  dropRatio: n(0.05, 0.95),
  /** Below these the baseline window is too sparse to judge (insufficient data, no finding). */
  minBaselineClicks: n(1, 1_000_000),
  minBaselineImpressions: n(1, 10_000_000),
  /** Days without a Search Console sync allowed inside the compared windows; more is an ingestion gap (no finding). */
  maxMissingDays: int(0, 7),
  /** Daily average position's standard deviation in the latest window at or above which a page is volatile. */
  volatilityPositionSd: n(0.5, 50),
  /** Days with at least five impressions needed before volatility is judged. */
  minVolatilityDays: int(7, 91),
  /** A query shared by two or more of the site's pages, with at least this many impressions in the latest window … */
  cannibalMinImpressions: n(1, 10_000_000),
  /** … where at least two pages each have this share of them, is overlapping search intent. */
  cannibalMinShare: n(0.05, 0.5),
  /** Queries listed per finding. */
  maxAffectedQueries: int(1, 20),
  /** Suggestions made per scan at most (highest score first); the rest wait for the next scan. */
  maxSuggestions: int(1, 200),
  /** GSC countries (three-letter codes as Search Console gives them) to read; empty = every market. */
  markets: z.array(z.string().trim().toLowerCase().regex(/^[a-z]{2,3}$/)).max(50),
  /** Devices (desktop, mobile, tablet); empty = every device. */
  devices: z.array(z.enum(["desktop", "mobile", "tablet"])).max(3),
});
export type Thresholds = z.infer<typeof thresholdsSchema>;

export const DEFAULT_THRESHOLDS: Thresholds = {
  windowDays: 28,
  sustainWindows: 2,
  dropRatio: 0.3,
  minBaselineClicks: 20,
  minBaselineImpressions: 200,
  maxMissingDays: 0,
  volatilityPositionSd: 3,
  minVolatilityDays: 14,
  cannibalMinImpressions: 50,
  cannibalMinShare: 0.2,
  maxAffectedQueries: 5,
  maxSuggestions: 20,
  markets: [],
  devices: [],
};

export type AttentionSettings = {
  paused: boolean;
  /** Why it is paused: "setting" (an admin), "environment" (SEO_ATTENTION_PAUSED), or null. */
  pausedBy: "setting" | "environment" | null;
  thresholds: Thresholds;
  thresholdVersion: string;
  updatedAt: string | null;
  updatedBy: string | null;
};

const stored = z.object({ paused: z.boolean().optional(), thresholds: thresholdsSchema.partial().optional(), thresholdVersion: z.string().max(80).optional() }).passthrough();

export const envPaused = (env: Record<string, string | undefined> = process.env) => /^(1|true|on|yes)$/i.test((env.SEO_ATTENTION_PAUSED ?? "").trim());

export async function getAttentionSettings(db: Db, given?: Record<string, string | undefined>): Promise<AttentionSettings> {
  const env = await runtimeEnv(given);
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, SETTING_KEY));
  const parsed = stored.safeParse(row?.value ?? {});
  const v = parsed.success ? parsed.data : {};
  // A stored threshold that no longer validates falls back to its default (never a half-valid set).
  const merged = thresholdsSchema.safeParse({ ...DEFAULT_THRESHOLDS, ...(v.thresholds ?? {}) });
  const thresholds = merged.success ? merged.data : DEFAULT_THRESHOLDS;
  const custom = merged.success && v.thresholds && Object.keys(v.thresholds).length > 0;
  const paused = envPaused(env) || v.paused === true;
  return {
    paused,
    pausedBy: envPaused(env) ? "environment" : v.paused === true ? "setting" : null,
    thresholds,
    thresholdVersion: custom ? (v.thresholdVersion ?? "custom") : DEFAULT_THRESHOLD_VERSION,
    updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export const settingsPatch = z
  .object({ paused: z.boolean().optional(), thresholds: thresholdsSchema.partial().optional(), resetThresholds: z.literal(true).optional() })
  .strict()
  .refine((p) => p.paused !== undefined || p.thresholds || p.resetThresholds, "Nothing to change.")
  .refine((p) => !(p.thresholds && p.resetThresholds), "Either change thresholds or reset them, not both.");
export type SettingsPatch = z.infer<typeof settingsPatch>;

/** Writes the patch; returns the settings before and after (for the audit log). */
export async function updateAttentionSettings(db: Db, by: string, patch: SettingsPatch, now = new Date()): Promise<{ before: AttentionSettings; after: AttentionSettings }> {
  const before = await getAttentionSettings(db);
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, SETTING_KEY));
  const cur = (stored.safeParse(row?.value ?? {}).success ? (row?.value as Record<string, unknown>) : {}) ?? {};
  const next: Record<string, unknown> = { ...cur };
  if (patch.paused !== undefined) next.paused = patch.paused;
  if (patch.resetThresholds) {
    delete next.thresholds;
    delete next.thresholdVersion;
  }
  if (patch.thresholds) {
    const merged = thresholdsSchema.parse({ ...before.thresholds, ...patch.thresholds });
    const changed = Object.fromEntries(Object.entries(merged).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(DEFAULT_THRESHOLDS[k as keyof Thresholds])));
    if (Object.keys(changed).length) {
      next.thresholds = changed;
      next.thresholdVersion = `custom-${now.toISOString().slice(0, 19)}Z`;
    } else {
      delete next.thresholds;
      delete next.thresholdVersion;
    }
  }
  await db
    .insert(schema.setting)
    .values({ key: SETTING_KEY, value: next, updatedBy: by, updatedAt: now })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: by, updatedAt: now } });
  return { before, after: await getAttentionSettings(db) };
}
