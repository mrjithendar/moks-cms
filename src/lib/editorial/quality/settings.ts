import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import type { QualitySettings } from "./checks";
import { DEFAULT_ORIGINALITY } from "./originality";

/**
 * Quality review settings (D-180; Editorial → Editorial Settings → Writing → Quality Controls → Quality review): one JSON document in `setting`
 * (key "editorial_quality").
 *
 * - `enabled`: every calendar draft is checked once its images are in (the rules, the Visual Auditor and the Editorial
 *   Quality Reviewer), and waits as "Ready for review" for a person's approval before the publishing policy acts on
 *   it. Off: the pipeline behaves as before (D-148) and checks run only when a person asks for them.
 * - `images`: your minimum width and height (pixels) and maximum file size (bytes). Empty: not checked.
 * - `duplicateSimilarity`: text similarity to another live post (0–1) at or above which the duplicate-content check
 *   fails. Empty: the closest post is reported, never failed.
 *
 * - `originality` (KAN-171, D-389): your minimum originality score (empty: reported only), and the copying limits of
 *   the source-copying check: the share of one paragraph found in a single research source at which it is a copy, and
 *   the share of the whole article found in one source above which it fails.
 *
 * Nothing starts with a number, except copying (D-389): every other limit is yours.
 */
export const QUALITY_SETTINGS_KEY = "editorial_quality";

const optionalInt = (max: number) => z.union([z.number().int().min(1).max(max), z.null()]);
export const qualitySettingsSchema = z.object({
  enabled: z.boolean(),
  images: z.object({ minWidth: optionalInt(20_000), minHeight: optionalInt(20_000), maxBytes: optionalInt(200 * 1024 * 1024) }),
  duplicateSimilarity: z.union([z.number().min(0.05).max(1), z.null()]),
  originality: z
    .object({
      minScore: z.union([z.number().int().min(1).max(100), z.null()]),
      sourceOverlap: z.number().min(0.01).max(1),
      paragraphCopy: z.number().min(0.3).max(1),
    })
    .default(DEFAULT_ORIGINALITY),
});

export const DEFAULT_QUALITY_SETTINGS: QualitySettings = { enabled: false, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null, originality: DEFAULT_ORIGINALITY };

function merge(raw: unknown): QualitySettings {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<QualitySettings>;
  const parsed = qualitySettingsSchema.safeParse({ ...DEFAULT_QUALITY_SETTINGS, ...v, images: { ...DEFAULT_QUALITY_SETTINGS.images, ...(v.images ?? {}) }, originality: { ...DEFAULT_ORIGINALITY, ...(v.originality ?? {}) } });
  return parsed.success ? parsed.data : DEFAULT_QUALITY_SETTINGS;
}

export async function getQualitySettings(db?: Db): Promise<QualitySettings> {
  db ??= await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, QUALITY_SETTINGS_KEY));
  return merge(row?.value);
}

export class QualitySettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveQualitySettings(raw: unknown, actorId: string | null): Promise<{ before: QualitySettings; after: QualitySettings }> {
  const parsed = qualitySettingsSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new QualitySettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const before = await getQualitySettings();
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: QUALITY_SETTINGS_KEY, value: parsed.data, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: parsed.data, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after: parsed.data };
}
