import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { PostError } from "@/lib/posts";
import type { Actor } from "@/lib/lab-cloud/cloud-audit";
import { checkFile, sha256, type MediaKind } from "@/lib/lab-experiments/media/safety";
import { bandColour, box, MIN_EDGE, MOTION_VARIANT_NAMES, MOTION_VARIANTS, transformOf, withBand, type MotionVariant } from "./derive";
import { renderMark, type Size, type Tone } from "./mark";
import { place, placedSize, scaleRects, type Placement, type Rect } from "./place";
import { toneOf, type Raw } from "./pixels";
import { BrandError, type BrandSettings } from "./settings";
import { activeBrand, MOTION_KINDS, protectedAreas, type ActiveBrand, type DerivativeView } from "./service";

/**
 * Screen recordings and clips (KAN-194, KAN-215, D-432). The CMS has no FFmpeg, so it draws the mark and decides where
 * it goes, exactly as for stills (same settings, same placement rules, same protected areas, same tone choice), and
 * the Lab Manager's bounded FFmpeg job lays that mark over every frame of the private master, strips the container
 * metadata and checks every decoded frame before it sends the branded copy back. The CMS then checks that copy again
 * against what it drew: the mark's bytes, its place and size, the branding version and the master's checksum. A copy
 * made for older branding or an older master is refused. Branded copies are stored `ready` and published only when a
 * reviewer approves or regenerates the asset, like every other Lab visual.
 */

export { MOTION_VARIANT_NAMES, MOTION_VARIANTS, type MotionVariant };
/** A clip or recording the Lab Manager failed to brand this many times with the same branding is left for a person. */
export const MAX_MOTION_FAILURES = 3;
const LIVE_STATUSES = ["pending_review", "approved"] as const;

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
const isMotion = (kind: string) => (MOTION_KINDS as readonly string[]).includes(kind);

/** Video is scaled by width (as the clip render is) to even dimensions, which every encoder needs. */
export function motionTarget(variant: MotionVariant, master: Size): Size {
  const max = MOTION_VARIANTS[variant];
  let { width, height } = master;
  if (max && width > max) {
    height = (height * max) / width;
    width = max;
  }
  return { width: even(width), height: even(height) };
}

export interface MotionPlan {
  variant: MotionVariant;
  /** The frame after scaling, before any band. */
  width: number;
  height: number;
  /** Rows added below or above the frame when no corner is clear, and their grey level. Always an even height. */
  band: { edge: "top" | "bottom"; height: number; colour: number } | null;
  overlay: { png: Buffer; sha256: string; left: number; top: number; width: number; height: number };
  position: Placement["position"];
  tone: Tone;
  fontPx: number;
  transform: string[];
}

/**
 * Plan the mark for one variant. `posters` are frames of the master at its own size (first, middle, last), used to
 * pick a light or dark mark for what is under it. Without posters the mark assumes a dark frame, as a terminal is.
 */
export async function planMotion(s: BrandSettings, variant: MotionVariant, master: Size, protect: readonly Rect[], posters: readonly Buffer[] = []): Promise<MotionPlan> {
  if (!s.enabled || !s.apply.video) throw new BrandError("Watermarking of video is paused, so no public copy is made.", "paused");
  const size = motionTarget(variant, master);
  if (size.width < MIN_EDGE || size.height < MIN_EDGE) throw new BrandError(`The video is smaller than ${MIN_EDGE} px, too small to mark.`, "too_small");
  const probe = await renderMark(s, size, "dark");
  const placement = place(s, size, probe, scaleRects(protect, master, size));
  if (placement.band && placement.band.height % 2) placement.band = { ...placement.band, height: placement.band.height + 1 };
  const sharp = (await import("sharp")).default;
  const frames: Raw[] = [];
  for (const p of posters.slice(0, 3)) {
    const { data, info } = await sharp(p).resize({ width: size.width, height: size.height, fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    frames.push({ data, width: info.width, height: info.height });
  }
  const colour = frames.length ? bandColour(frames, placement) : placement.band ? 18 : 0;
  const tone: Tone = frames.length ? toneOf(frames.map((f) => withBand(f, placement, colour)), box(placement, probe)) : "dark";
  const mark = await renderMark(s, size, tone);
  const full = placedSize(size, placement);
  return {
    variant,
    width: size.width,
    height: size.height,
    band: placement.band ? { ...placement.band, colour } : null,
    overlay: { png: mark.png, sha256: sha256(mark.png), left: placement.left, top: placement.top, width: mark.width, height: mark.height },
    position: placement.position,
    tone,
    fontPx: mark.fontPx,
    transform: transformOf(master, size, { placement, tone }, `webm:${full.width}x${full.height}`),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The Lab Manager's calls

const HEX64 = /^[0-9a-f]{64}$/;
const dims = z.object({ width: z.number().int().min(2).max(7680), height: z.number().int().min(2).max(4320) }).strict();
const ids = { experimentId: z.string().regex(/^[a-z0-9-]{3,48}$/), assetId: z.string().uuid() };

export const motionSpecInput = z
  .object({
    ...ids,
    master: dims,
    /** Frames of the master at its own size, PNG, base64: first, middle and last. */
    posters: z.array(z.string().max(12_000_000)).min(1).max(3),
  })
  .strict();

export const motionBrandedInput = z
  .object({
    ...ids,
    variant: z.enum(MOTION_VARIANT_NAMES as [MotionVariant, ...MotionVariant[]]),
    masterSha256: z.string().regex(HEX64),
    brandDigest: z.string().regex(HEX64),
    master: dims,
    plan: z
      .object({
        width: z.number().int().positive(),
        height: z.number().int().positive(),
        tone: z.enum(["light", "dark"]),
        overlaySha256: z.string().regex(HEX64),
        left: z.number().int().min(0),
        top: z.number().int().min(0),
        band: z.object({ edge: z.enum(["top", "bottom"]), height: z.number().int().positive(), colour: z.number().int().min(0).max(255) }).strict().nullable(),
      })
      .strict(),
    job: z.object({ tool: z.string().max(80), argvSha256: z.string().regex(HEX64) }).strict(),
    result: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("ok"),
          contentBase64: z.string().max(30_000_000),
          verification: z
            .object({
              ok: z.literal(true),
              frames: z.number().int().positive(),
              checked: z.number().int().positive(),
              /** The smallest mean change inside the mark's box over all frames, and the largest outside it. */
              minInside: z.number().min(0),
              maxOutside: z.number().min(0),
              metadataStripped: z.literal(true),
            })
            .strict(),
        })
        .strict(),
      z.object({ status: z.literal("failed"), reason: z.string().trim().min(3).max(500) }).strict(),
    ]),
  })
  .strict();

type AssetRow = typeof schema.labMediaAsset.$inferSelect;
type DerivRow = typeof schema.labMediaDerivative.$inferSelect;
const dview = (r: DerivRow): DerivativeView => {
  const { body, ...rest } = r;
  return { ...rest, hasBody: Boolean(body && body.length) };
};

async function motionAsset(experimentId: string, assetId: string): Promise<AssetRow & { body: Buffer; sha256: string }> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labMediaAsset).where(and(eq(schema.labMediaAsset.id, assetId), eq(schema.labMediaAsset.experimentId, experimentId)));
  if (!row || !isMotion(row.kind)) throw new PostError("No such clip or recording.", 404);
  if (!(LIVE_STATUSES as readonly string[]).includes(row.status)) throw new PostError(`The ${row.kind} is ${row.status}: it is not branded.`, 409);
  if (!row.body || !row.sha256) throw new PostError("The asset has no private master to brand.", 409);
  return row as AssetRow & { body: Buffer; sha256: string };
}

async function videoBrand(): Promise<ActiveBrand> {
  const brand = await activeBrand();
  if (!brand.settings.enabled || !brand.settings.apply.video) throw new PostError("Watermarking of video is paused in the Lab settings, so no public copy is made.", 409);
  return brand;
}

async function postersOf(raw: readonly string[], master: Size): Promise<Buffer[]> {
  const sharp = (await import("sharp")).default;
  const out: Buffer[] = [];
  for (const b64 of raw) {
    const png = Buffer.from(b64, "base64");
    const meta = await sharp(png).metadata().catch(() => null);
    if (!meta || meta.format !== "png" || meta.width !== master.width || meta.height !== master.height) {
      throw new PostError("Each poster must be a PNG frame of the master at its own size.", 422);
    }
    out.push(png);
  }
  return out;
}

/** The clips and recordings that still need a branded copy for the active branding. */
export async function pendingMotion(limit = 20): Promise<{ experimentId: string; assetId: string; kind: string; masterSha256: string; bytes: number | null }[]> {
  const brand = await activeBrand();
  if (!brand.settings.enabled || !brand.settings.apply.video) return [];
  const db = await getDb();
  const rows = await db
    .select({ id: schema.labMediaAsset.id, experimentId: schema.labMediaAsset.experimentId, kind: schema.labMediaAsset.kind, sha256: schema.labMediaAsset.sha256, bytes: schema.labMediaAsset.bytes })
    .from(schema.labMediaAsset)
    .where(and(inArray(schema.labMediaAsset.kind, [...MOTION_KINDS]), inArray(schema.labMediaAsset.status, [...LIVE_STATUSES]), isNotNull(schema.labMediaAsset.body), isNotNull(schema.labMediaAsset.sha256)))
    .orderBy(schema.labMediaAsset.createdAt);
  const out: { experimentId: string; assetId: string; kind: string; masterSha256: string; bytes: number | null }[] = [];
  for (const r of rows) {
    const d = await db
      .select({ variant: schema.labMediaDerivative.variant, status: schema.labMediaDerivative.status })
      .from(schema.labMediaDerivative)
      .where(and(eq(schema.labMediaDerivative.assetId, r.id), eq(schema.labMediaDerivative.brandDigest, brand.digest), eq(schema.labMediaDerivative.masterSha256, r.sha256!)));
    const have = new Set(d.filter((x) => x.status === "ready" || x.status === "published").map((x) => x.variant));
    const failures = d.filter((x) => x.status === "failed").length;
    if (MOTION_VARIANT_NAMES.every((v) => have.has(v)) || failures >= MAX_MOTION_FAILURES) continue;
    out.push({ experimentId: r.experimentId, assetId: r.id, kind: r.kind, masterSha256: r.sha256!, bytes: r.bytes });
    if (out.length >= limit) break;
  }
  return out;
}

/** The private master, for the Lab Manager's FFmpeg job only (the internal callback). Never public. */
export async function motionMaster(experimentId: string, assetId: string): Promise<{ assetId: string; kind: string; contentType: string; sha256: string; contentBase64: string }> {
  const a = await motionAsset(experimentId, assetId);
  return { assetId: a.id, kind: a.kind, contentType: a.contentType ?? "video/webm", sha256: a.sha256, contentBase64: a.body.toString("base64") };
}

/** What the FFmpeg job must draw for each variant: the mark (PNG), where it goes and any band. */
export async function motionSpec(raw: z.input<typeof motionSpecInput>) {
  const input = motionSpecInput.parse(raw);
  const a = await motionAsset(input.experimentId, input.assetId);
  const brand = await videoBrand();
  const posters = await postersOf(input.posters, input.master);
  const variants = [];
  for (const v of MOTION_VARIANT_NAMES) {
    let p: MotionPlan;
    try {
      p = await planMotion(brand.settings, v, input.master, protectedAreas(a), posters);
    } catch (e) {
      if (e instanceof BrandError) throw new PostError(e.message, 409);
      throw e;
    }
    variants.push({ variant: v, width: p.width, height: p.height, band: p.band, tone: p.tone, position: p.position, fontPx: p.fontPx, transform: p.transform, overlay: { ...p.overlay, png: undefined, pngBase64: p.overlay.png.toString("base64") } });
  }
  return { assetId: a.id, kind: a.kind, masterSha256: a.sha256, brandVersion: brand.version, brandDigest: brand.digest, variants };
}

/**
 * Store the branded copy the FFmpeg job sent back, after checking it against what this module draws for the same
 * settings, master and frame: the mark's bytes, its place and the band. A failure is recorded and nothing is stored.
 */
export async function registerBrandedMotion(actor: Actor, raw: z.input<typeof motionBrandedInput>): Promise<{ derivative: DerivativeView; complete: boolean; replay: boolean }> {
  const input = motionBrandedInput.parse(raw);
  const a = await motionAsset(input.experimentId, input.assetId);
  if (input.masterSha256 !== a.sha256) throw new PostError("The copy was made from another master: make it again from the current one.", 409);
  const brand = await videoBrand();
  if (input.brandDigest !== brand.digest) throw new PostError("The branding changed while the copy was made: make it again with the current branding.", 409);
  const db = await getDb();
  const base = { assetId: a.id, experimentId: a.experimentId, runId: a.runId, variant: input.variant, masterSha256: a.sha256, brandVersion: brand.version, brandDigest: brand.digest, createdBy: actor.label };
  const fail = async (message: string) => {
    const [row] = await db.insert(schema.labMediaDerivative).values({ ...base, status: "failed", error: message.slice(0, 500) }).returning();
    await audit(actor, "lab.media.brand_failed", a.experimentId, { asset: a.id, variant: input.variant, error: message.slice(0, 200) }, { severity: "warning" });
    return row!;
  };
  if (input.result.status === "failed") {
    const row = await fail(`FFmpeg: ${input.result.reason}`);
    return { derivative: dview(row), complete: false, replay: false };
  }
  const expected = await planMotion(brand.settings, input.variant, input.master, protectedAreas(a), []).catch((e) => {
    if (e instanceof BrandError) throw new PostError(e.message, 409);
    throw e;
  });
  // The tone depends on the frames, so the mark is drawn again in the tone the job used and compared byte for byte.
  const mark = await renderMark(brand.settings, { width: expected.width, height: expected.height }, input.plan.tone);
  const p = input.plan;
  const sameBand = (p.band === null) === (expected.band === null) && (!p.band || (p.band.edge === expected.band!.edge && p.band.height === expected.band!.height));
  const problems: string[] = [];
  if (p.width !== expected.width || p.height !== expected.height) problems.push(`frame ${p.width}x${p.height}, expected ${expected.width}x${expected.height}`);
  if (p.overlaySha256 !== sha256(mark.png)) problems.push("the mark is not the one the CMS draws for the current branding");
  if (p.left !== expected.overlay.left || p.top !== expected.overlay.top || !sameBand) problems.push("the mark is not where the CMS places it");
  const bytes = Buffer.from(input.result.contentBase64, "base64");
  const file = checkFile(a.kind as MediaKind, bytes);
  if (!file.ok) problems.push(`the copy failed the media checks (${file.findings.map((f) => f.code).join(", ")})`);
  if (file.sha256 === a.sha256) problems.push("the copy is the master itself");
  const v = input.result.verification;
  if (v.checked !== v.frames) problems.push(`only ${v.checked} of ${v.frames} frames were checked`);
  if (problems.length) {
    const row = await fail(`Refused: ${problems.join("; ")}`);
    return { derivative: dview(row), complete: false, replay: false };
  }
  const [existing] = await db
    .select()
    .from(schema.labMediaDerivative)
    .where(and(eq(schema.labMediaDerivative.assetId, a.id), eq(schema.labMediaDerivative.variant, input.variant), eq(schema.labMediaDerivative.brandDigest, brand.digest), eq(schema.labMediaDerivative.masterSha256, a.sha256), inArray(schema.labMediaDerivative.status, ["ready", "published"])));
  let row: DerivRow | undefined = existing;
  const replay = Boolean(existing);
  if (!row) {
    const full = { width: p.width, height: p.height + (p.band?.height ?? 0) };
    [row] = await db
      .insert(schema.labMediaDerivative)
      .values({
        ...base,
        status: "ready",
        sha256: file.sha256,
        bytes: bytes.length,
        contentType: file.contentType ?? "video/webm",
        width: full.width,
        height: full.height,
        frames: v.frames,
        body: bytes,
        placement: { left: p.left, top: p.top, position: expected.position, band: p.band, fontPx: mark.fontPx },
        tone: p.tone,
        transform: [...expected.transform, `ffmpeg:${input.job.tool}:${input.job.argvSha256.slice(0, 16)}`, "strip-metadata"],
        verification: { ok: true, frames: v.frames, checked: v.checked, minInside: v.minInside, maxOutside: v.maxOutside, by: "lab-manager-ffmpeg", markSha256: p.overlaySha256 },
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      [row] = await db
        .select()
        .from(schema.labMediaDerivative)
        .where(and(eq(schema.labMediaDerivative.assetId, a.id), eq(schema.labMediaDerivative.variant, input.variant), eq(schema.labMediaDerivative.brandDigest, brand.digest), eq(schema.labMediaDerivative.masterSha256, a.sha256), inArray(schema.labMediaDerivative.status, ["ready", "published"])));
    }
    if (!row) throw new PostError("The branded copy could not be stored.", 409);
    await audit(actor, "lab.media.motion_branded", a.experimentId, { asset: a.id, variant: input.variant, master: a.sha256, sha256: file.sha256, brandVersion: brand.version, frames: v.frames }, {});
  }
  const [counted] = await db
    .select({ n: sql<number>`count(distinct ${schema.labMediaDerivative.variant})::int` })
    .from(schema.labMediaDerivative)
    .where(and(eq(schema.labMediaDerivative.assetId, a.id), eq(schema.labMediaDerivative.brandDigest, brand.digest), eq(schema.labMediaDerivative.masterSha256, a.sha256), inArray(schema.labMediaDerivative.status, ["ready", "published"])));
  return { derivative: dview(row), complete: (counted?.n ?? 0) >= MOTION_VARIANT_NAMES.length, replay };
}
