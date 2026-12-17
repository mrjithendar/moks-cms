import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import type { Actor } from "@/lib/lab-cloud/cloud-audit";
import { deriveStill, MOTION_VARIANT_NAMES, VARIANT_NAMES, type Derived, type Variant } from "./derive";
import type { Rect } from "./place";
import { BRAND_VERSION, BrandError, DEFAULT_BRAND, brandDigest, brandSettings, logoInput, sanitiseLogo, type BrandSettings } from "./settings";

/**
 * The MOKS-Labs publication pipeline (KAN-195, D-430): versioned branding settings, and branded derivatives of Lab
 * media masters. A master (lab_media_asset.body) stays private in the CMS database; only derivatives that passed their
 * per-frame check are copied to public R2, under a key that carries their own checksum. Regeneration always starts
 * from the master, so a copy never carries two marks. Clips and recordings are branded by the Lab Manager's bounded
 * FFmpeg job (KAN-215) with the mark this module draws.
 */

export type BrandStorage = { put(key: string, body: Buffer, contentType: string): Promise<void>; del(key: string): Promise<void> };
export type BrandDeps = { storage?: BrandStorage; now?: Date };

const IMMUTABLE = "public, max-age=31536000, immutable";
const defaultStorage: BrandStorage = {
  async put(key, body, contentType) {
    const { putObject } = await import("@/lib/storage");
    const { createHash } = await import("node:crypto");
    await putObject(key, body, { contentType, cacheControl: IMMUTABLE, contentMd5: createHash("md5").update(body).digest("base64") });
  },
  async del(key) {
    const { deleteObject } = await import("@/lib/storage");
    await deleteObject(key);
  },
};

/** Variants copied to public R2. `export` stays in the CMS for publication bundles and evidence reports (KAN-216). */
export const PUBLIC_VARIANTS: readonly Variant[] = ["article", "preview", "thumbnail", "download"];
/** Kinds this module brands itself; clips and recordings come back branded from the Lab Manager's FFmpeg job. */
export const STILL_KINDS = ["screenshot", "terminal", "chart", "gif"] as const;
export const MOTION_KINDS = ["recording", "clip"] as const;

export interface ActiveBrand {
  version: number;
  settings: BrandSettings;
  digest: string;
}

const who = (a: Actor) => a.label;

// ---------------------------------------------------------------------------------------------------------------
// Settings

export async function activeBrand(): Promise<ActiveBrand> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labBrandSettings).where(eq(schema.labBrandSettings.active, true));
  if (!row) return { version: 0, settings: DEFAULT_BRAND, digest: brandDigest(DEFAULT_BRAND) };
  const parsed = brandSettings.safeParse(row.settings);
  // A stored record that no longer parses pauses branding rather than publishing with unknown settings.
  if (!parsed.success) return { version: row.version, settings: { ...DEFAULT_BRAND, enabled: false }, digest: row.digest };
  return { version: row.version, settings: parsed.data, digest: row.digest };
}

const settingsInput = brandSettings.omit({ logo: true }).extend({
  /** null removes the logo, {keep: true} keeps the current one, {type, base64} uploads a new one (checked). */
  logo: z.union([z.null(), z.object({ keep: z.literal(true) }).strict(), logoInput]),
});
export const saveInput = z.object({ settings: settingsInput, note: z.string().trim().max(300).optional() }).strict();
export const rollbackInput = z.object({ version: z.number().int().positive(), note: z.string().trim().max(300).optional() }).strict();
export const previewInput = z
  .object({ settings: settingsInput, background: z.enum(["light", "dark"]), device: z.enum(["mobile", "desktop"]) })
  .strict();

async function resolveSettings(raw: z.infer<typeof settingsInput>, current: ActiveBrand): Promise<BrandSettings> {
  const logo = raw.logo === null ? null : "keep" in raw.logo ? current.settings.logo : await sanitiseLogo(raw.logo);
  return brandSettings.parse({ ...raw, logo });
}

const asPostError = (e: unknown) => (e instanceof BrandError ? new PostError(e.message, 422) : e);

async function addVersion(actor: Actor, settings: BrandSettings, note: string | null, action: string, extra: Record<string, unknown> = {}): Promise<ActiveBrand> {
  const db = await getDb();
  const digest = brandDigest(settings);
  const version = await db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE "lab_brand_settings" IN SHARE ROW EXCLUSIVE MODE`);
    const [top] = await tx.select({ max: sql<number>`COALESCE(MAX(${schema.labBrandSettings.version}), 0)` }).from(schema.labBrandSettings);
    const next = Number(top?.max ?? 0) + 1;
    await tx.update(schema.labBrandSettings).set({ active: false }).where(eq(schema.labBrandSettings.active, true));
    await tx.insert(schema.labBrandSettings).values({ version: Number(next), settings, digest, active: true, note, createdBy: who(actor) });
    return Number(next);
  });
  await audit(actor, action, `lab-brand:${version}`, { version, digest, enabled: settings.enabled, logo: settings.logo?.sha256 ?? null, ...extra }, {});
  return { version, settings, digest };
}

/** Save new branding settings as a new active version (a no-op when nothing changed). */
export async function saveBrand(actor: Actor, raw: z.input<typeof saveInput>): Promise<ActiveBrand> {
  const input = saveInput.parse(raw);
  const current = await activeBrand();
  const settings = await resolveSettings(input.settings, current).catch((e) => {
    throw asPostError(e);
  });
  if (brandDigest(settings) === current.digest && current.version > 0) return current;
  return addVersion(actor, settings, input.note ?? null, "lab.brand.saved", { previous: current.version });
}

/** Make an earlier version active again, as a new version (history is never rewritten). */
export async function rollbackBrand(actor: Actor, raw: z.input<typeof rollbackInput>): Promise<ActiveBrand> {
  const input = rollbackInput.parse(raw);
  const db = await getDb();
  const [row] = await db.select().from(schema.labBrandSettings).where(eq(schema.labBrandSettings.version, input.version));
  if (!row) throw new PostError("No such branding version.", 404);
  const settings = brandSettings.parse(row.settings);
  const current = await activeBrand();
  return addVersion(actor, settings, input.note ?? `Rolled back to version ${row.version}`, "lab.brand.rolled_back", { from: current.version, to: row.version });
}

export type BrandVersionView = { version: number; digest: string; active: boolean; note: string | null; createdBy: string; createdAt: Date; settings: Omit<BrandSettings, "logo"> & { logo: { type: string; sha256: string } | null } };

export async function brandHistory(): Promise<{ active: ActiveBrand; versions: BrandVersionView[]; defaults: BrandSettings; pipeline: string }> {
  const db = await getDb();
  const rows = await db.select().from(schema.labBrandSettings).orderBy(desc(schema.labBrandSettings.version)).limit(50);
  const versions = rows.map((r) => {
    const s = r.settings as BrandSettings;
    return { version: r.version, digest: r.digest, active: r.active, note: r.note, createdBy: r.createdBy, createdAt: r.createdAt, settings: { ...s, logo: s.logo ? { type: s.logo.type, sha256: s.logo.sha256 } : null } };
  });
  return { active: await activeBrand(), versions, defaults: DEFAULT_BRAND, pipeline: BRAND_VERSION };
}

/**
 * A live preview of (possibly unsaved) settings on a synthetic light or dark frame at mobile or desktop size. Never
 * uses real evidence, so a preview can show nothing private.
 */
export async function previewBrand(raw: z.input<typeof previewInput>): Promise<{ png: string; width: number; height: number; placement: Derived["placement"]; tone: string }> {
  const input = previewInput.parse(raw);
  const current = await activeBrand();
  try {
    const settings = await resolveSettings(input.settings, current);
    const frame = await sampleFrame(input.background, input.device);
    const d = await deriveStill(frame.png, { ...settings, enabled: true, apply: { ...settings.apply, image: true } }, { variant: "download", protect: frame.protect });
    return { png: d.bytes.toString("base64"), width: d.width, height: d.height, placement: d.placement, tone: d.tone };
  } catch (e) {
    throw asPostError(e);
  }
}

/** A synthetic terminal (dark) or browser page (light), with a protected caption line along the bottom on mobile. */
export async function sampleFrame(background: "light" | "dark", device: "mobile" | "desktop"): Promise<{ png: Buffer; protect: Rect[] }> {
  const sharp = (await import("sharp")).default;
  const [w, h] = device === "mobile" ? [390, 844] : [1440, 900];
  const bg = background === "dark" ? "#0f172a" : "#f8fafc";
  const fg = background === "dark" ? "#e2e8f0" : "#1e293b";
  const lines = Array.from({ length: 8 }, (_, i) => `<rect x="${Math.round(w * 0.05)}" y="${Math.round(h * 0.08) + i * Math.round(h * 0.06)}" width="${Math.round(w * (0.4 + ((i * 37) % 45) / 100))}" height="${Math.round(h * 0.02)}" rx="3" fill="${fg}" fill-opacity="0.7"/>`).join("");
  const caption = { left: 0, top: h - Math.round(h * 0.06), width: w, height: Math.round(h * 0.06) };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${bg}"/>${lines}<rect x="0" y="${caption.top}" width="${w}" height="${caption.height}" fill="${fg}" fill-opacity="0.12"/></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return { png, protect: device === "mobile" ? [caption] : [] };
}

// ---------------------------------------------------------------------------------------------------------------
// Derivatives

type Asset = typeof schema.labMediaAsset.$inferSelect;
type DerivRow = typeof schema.labMediaDerivative.$inferSelect;
export type DerivativeView = Omit<DerivRow, "body"> & { hasBody: boolean };
const dview = (r: DerivRow): DerivativeView => {
  const { body, ...rest } = r;
  return { ...rest, hasBody: Boolean(body && body.length) };
};

export function derivativeKey(experimentId: string, assetId: string, variant: Variant, sha: string, contentType: string): string {
  const ext = contentType === "image/gif" ? "gif" : contentType === "video/mp4" ? "mp4" : contentType === "video/webm" ? "webm" : "png";
  return `jithendar/www/media/lab/${experimentId}/${assetId}/${variant}-${sha.slice(0, 16)}.${ext}`;
}

/** True when the bytes are a branded copy this pipeline made: such a file is never accepted as a new master. */
export async function isKnownDerivative(sha256: string): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.select({ id: schema.labMediaDerivative.id }).from(schema.labMediaDerivative).where(eq(schema.labMediaDerivative.sha256, sha256)).limit(1);
  return Boolean(row);
}

/** Areas of the master that must stay clear, recorded with the capture (KAN-194) or the chart (axes, labels). */
export function protectedAreas(asset: Pick<Asset, "source" | "chartInput">): Rect[] {
  const raw = (asset.source as { protect?: unknown })?.protect ?? (asset.chartInput as { protect?: unknown } | null)?.protect;
  const parsed = z.array(z.object({ left: z.number().int().min(0), top: z.number().int().min(0), width: z.number().int().positive(), height: z.number().int().positive() })).max(64).safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

export type BrandOutcome = { derivatives: DerivativeView[]; published: DerivativeView[]; replay: boolean; brand: { version: number; digest: string } };

/**
 * Make (or reuse) every derivative of an asset from its master with the active branding, check each, and publish the
 * public ones. Any failure records the failed derivative and throws: no unbranded or unchecked copy is published, the
 * master is not touched. Older published derivatives of the asset are retired once the new ones are live.
 */
export async function brandAsset(actor: Actor, asset: Asset, deps: BrandDeps = {}): Promise<BrandOutcome> {
  const storage = deps.storage ?? defaultStorage;
  const now = deps.now ?? new Date();
  if (!asset.body || !asset.sha256 || !asset.contentType) throw new PostError("The asset has no private master to brand.", 409);
  const motion = (MOTION_KINDS as readonly string[]).includes(asset.kind);
  const brand = await activeBrand();
  const kind = motion ? "video" : asset.kind === "gif" ? "gif" : "image";
  if (!brand.settings.enabled || !brand.settings.apply[kind]) throw new PostError("Watermarking is paused in the Lab settings, so no public copy is made. The master stays private.", 409);
  const db = await getDb();
  const existing = await db
    .select()
    .from(schema.labMediaDerivative)
    .where(and(eq(schema.labMediaDerivative.assetId, asset.id), eq(schema.labMediaDerivative.brandDigest, brand.digest), eq(schema.labMediaDerivative.masterSha256, asset.sha256), inArray(schema.labMediaDerivative.status, ["ready", "published"])));
  const byVariant = new Map(existing.map((r) => [r.variant, r]));
  const protect = protectedAreas(asset);
  let made = 0;
  const rows: DerivRow[] = [];
  if (motion) {
    // Clips and recordings come back branded from the Lab Manager's FFmpeg job (lab-brand/motion.ts, D-432).
    const missing = MOTION_VARIANT_NAMES.filter((v) => !byVariant.has(v));
    if (missing.length) {
      throw new PostError(`The Lab Manager has not sent the branded ${missing.join(" and ")} copy of this ${asset.kind} for the current branding yet. It makes them on its next pass; try again after that. Nothing was published.`, 409);
    }
  }
  for (const variant of motion ? MOTION_VARIANT_NAMES : VARIANT_NAMES) {
    const have = byVariant.get(variant);
    if (have) {
      rows.push(have);
      continue;
    }
    let d: Derived;
    try {
      d = await deriveStill(asset.body, brand.settings, { variant, protect });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await db.insert(schema.labMediaDerivative).values({
        assetId: asset.id,
        experimentId: asset.experimentId,
        runId: asset.runId,
        variant,
        status: "failed",
        masterSha256: asset.sha256,
        brandVersion: brand.version,
        brandDigest: brand.digest,
        error: message.slice(0, 500),
        createdBy: who(actor),
      });
      await audit(actor, "lab.media.brand_failed", asset.experimentId, { asset: asset.id, variant, error: message.slice(0, 200) }, { severity: "warning" });
      throw new PostError(`The ${variant} copy could not be branded (${message}). Nothing was published; the master is unchanged.`, 409);
    }
    if (d.sha256 === asset.sha256) throw new PostError("The branded copy is identical to the master, so it carries no mark.", 409);
    const [row] = await db
      .insert(schema.labMediaDerivative)
      .values({
        assetId: asset.id,
        experimentId: asset.experimentId,
        runId: asset.runId,
        variant,
        status: "ready",
        masterSha256: asset.sha256,
        sha256: d.sha256,
        bytes: d.bytes.length,
        contentType: d.contentType,
        width: d.width,
        height: d.height,
        frames: d.frames,
        body: d.bytes,
        brandVersion: brand.version,
        brandDigest: brand.digest,
        placement: { ...d.placement, fontPx: d.fontPx },
        tone: d.tone,
        transform: d.transform,
        verification: { ok: true, frames: d.verification.frames, checks: d.verification.checks.length > 12 ? [...d.verification.checks.slice(0, 6), ...d.verification.checks.slice(-6)] : d.verification.checks },
        createdBy: who(actor),
      })
      .onConflictDoNothing()
      .returning();
    if (row) {
      made++;
      rows.push(row);
    } else {
      const [again] = await db
        .select()
        .from(schema.labMediaDerivative)
        .where(and(eq(schema.labMediaDerivative.assetId, asset.id), eq(schema.labMediaDerivative.variant, variant), eq(schema.labMediaDerivative.brandDigest, brand.digest), eq(schema.labMediaDerivative.masterSha256, asset.sha256), inArray(schema.labMediaDerivative.status, ["ready", "published"])));
      if (again) rows.push(again);
    }
  }
  const published: DerivRow[] = [];
  for (const r of rows) {
    if (!PUBLIC_VARIANTS.includes(r.variant as Variant) || r.status === "published") {
      if (r.status === "published") published.push(r);
      continue;
    }
    if (!r.body || !r.sha256 || !r.contentType) continue;
    const key = derivativeKey(asset.experimentId, asset.id, r.variant as Variant, r.sha256, r.contentType);
    await storage.put(key, r.body, r.contentType);
    const [u] = await db
      .update(schema.labMediaDerivative)
      .set({ status: "published", r2Key: key, publishedAt: now, updatedAt: now })
      .where(and(eq(schema.labMediaDerivative.id, r.id), eq(schema.labMediaDerivative.status, "ready")))
      .returning();
    if (u) published.push(u);
  }
  // Older published copies of this asset (other branding or master) are retired only now the new ones are live.
  const keep = rows.map((r) => r.id);
  await retireDerivatives(asset.id, { storage, now, except: keep });
  const final = await db.select().from(schema.labMediaDerivative).where(inArray(schema.labMediaDerivative.id, keep));
  if (made) {
    await audit(actor, "lab.media.branded", asset.experimentId, {
      asset: asset.id,
      master: asset.sha256,
      brandVersion: brand.version,
      brandDigest: brand.digest,
      derivatives: final.map((r) => ({ variant: r.variant, sha256: r.sha256, published: r.status === "published" })),
    }, {});
  }
  return { derivatives: final.map(dview), published: final.filter((r) => r.status === "published").map(dview), replay: made === 0, brand: { version: brand.version, digest: brand.digest } };
}

/** Remove the public copies of an asset's derivatives (quarantine, expiry, regeneration). Their records are kept. */
export async function retireDerivatives(assetId: string, opts: { storage?: BrandStorage; now?: Date; except?: readonly string[] } = {}): Promise<number> {
  const storage = opts.storage ?? defaultStorage;
  const now = opts.now ?? new Date();
  const db = await getDb();
  const conds = [eq(schema.labMediaDerivative.assetId, assetId), inArray(schema.labMediaDerivative.status, ["ready", "published"])];
  const rows = await db.select({ id: schema.labMediaDerivative.id, r2Key: schema.labMediaDerivative.r2Key }).from(schema.labMediaDerivative).where(and(...conds));
  let n = 0;
  for (const r of rows) {
    if (opts.except?.includes(r.id)) continue;
    if (r.r2Key) await storage.del(r.r2Key);
    await db.update(schema.labMediaDerivative).set({ status: "retired", r2Key: null, body: null, retiredAt: now, updatedAt: now }).where(eq(schema.labMediaDerivative.id, r.id));
    n++;
  }
  return n;
}

/** An asset's derivatives, newest first, without bytes. */
export async function derivativesOf(assetId: string): Promise<DerivativeView[]> {
  const db = await getDb();
  const rows = await db.select().from(schema.labMediaDerivative).where(eq(schema.labMediaDerivative.assetId, assetId)).orderBy(desc(schema.labMediaDerivative.createdAt));
  return rows.map(dview);
}

/** Every published derivative of an experiment: what an article, report or publication bundle may use (KAN-216). */
export async function publishedDerivatives(experimentId: string): Promise<DerivativeView[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.labMediaDerivative)
    .where(and(eq(schema.labMediaDerivative.experimentId, experimentId), eq(schema.labMediaDerivative.status, "published"), ne(schema.labMediaDerivative.variant, "export")))
    .orderBy(desc(schema.labMediaDerivative.publishedAt));
  return rows.map(dview);
}

/** The default settings, in the shape the save and preview actions take (no logo). */
export const DEFAULT_BRAND_INPUT: z.input<typeof settingsInput> = { ...DEFAULT_BRAND, logo: null };
