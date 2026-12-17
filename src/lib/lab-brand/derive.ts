import { createHash } from "node:crypto";
import { BrandError, type BrandSettings } from "./settings";
import { renderMark, type Size, type Tone } from "./mark";
import { place, placedSize, scaleRects, type Placement, type Rect } from "./place";
import { checkFrame, markPresent, toneOf, type FrameCheck, type Raw } from "./pixels";

/**
 * Branded derivatives of a private sanitised master (KAN-195, D-430). Every derivative is made from the master, never
 * from another derivative, so regenerating gives exactly one mark however often it runs, and the master is never
 * written. Stills are resized first and marked after the final crop; animated GIFs are marked frame by frame with
 * their timing and loop kept. Each result is checked pixel by pixel before it is returned: the mark is present in
 * every frame and nothing outside it changed.
 */

export const VARIANTS = { article: 1600, preview: 800, thumbnail: 320, download: null, export: null } as const;
export type Variant = keyof typeof VARIANTS;
export const VARIANT_NAMES = Object.keys(VARIANTS) as Variant[];
/** Clips and recordings get an article copy (at most 1280 px wide, as the clip render) and a full-size download (D-432). */
export const MOTION_VARIANTS = { article: 1280, download: null } as const;
export type MotionVariant = keyof typeof MOTION_VARIANTS;
export const MOTION_VARIANT_NAMES = Object.keys(MOTION_VARIANTS) as MotionVariant[];

export const MIN_EDGE = 96;
const MAX_GIF_FRAMES = 900;
const MAX_GIF_PIXELS = 160_000_000;
/** GIF frames go through a palette, so an unmarked pixel may move by a little; no more than this. */
const GIF_TOLERANCE = 40;
const GIF_MAX_CHANGED = 0.01;

export interface Derived {
  bytes: Buffer;
  sha256: string;
  contentType: "image/png" | "image/gif";
  width: number;
  height: number;
  frames: number;
  placement: Placement;
  tone: Tone;
  fontPx: number;
  transform: string[];
  verification: { ok: true; frames: number; checks: FrameCheck[] };
}

export interface DeriveOptions {
  variant: Variant;
  /** Areas of the master, in its own pixels, that must stay clear (KAN-194). */
  protect?: readonly Rect[];
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function assertApplies(s: BrandSettings, kind: "image" | "gif") {
  if (!s.enabled || !s.apply[kind]) throw new BrandError("Watermarking is paused, so no public copy is made.", "paused");
}

function target(variant: Variant, size: Size): Size {
  const max = VARIANTS[variant];
  if (!max || (size.width <= max && size.height <= max)) return size;
  const k = max / Math.max(size.width, size.height);
  return { width: Math.max(1, Math.round(size.width * k)), height: Math.max(1, Math.round(size.height * k)) };
}

/** Add the band (if any) to a raw frame, in a colour that matches the edge it extends. */
export function withBand(f: Raw, p: Placement, colour: number): Raw {
  if (!p.band) return f;
  const height = f.height + p.band.height;
  const data = Buffer.alloc(f.width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = colour;
    data[i + 1] = colour;
    data[i + 2] = colour;
    data[i + 3] = 255;
  }
  const offset = p.band.edge === "top" ? p.band.height * f.width * 4 : 0;
  f.data.copy(data, offset);
  return { data, width: f.width, height };
}

export function bandColour(frames: readonly Raw[], p: Placement): number {
  if (!p.band) return 0;
  const f = frames[0]!;
  const rows = Math.max(1, Math.round(f.height * 0.03));
  const edge: Rect = { left: 0, top: p.band.edge === "top" ? 0 : f.height - rows, width: f.width, height: rows };
  return toneOf(frames, edge) === "light" ? 244 : 18;
}

/** Where the mark's box is, in the banded frame's coordinates. */
export function box(p: Placement, mark: Size): Rect {
  return { left: p.left, top: p.top, width: mark.width, height: mark.height };
}

async function markFrames(s: BrandSettings, frames: Raw[], master: Size, protect: readonly Rect[]) {
  const size = { width: frames[0]!.width, height: frames[0]!.height };
  if (size.width < MIN_EDGE || size.height < MIN_EDGE) throw new BrandError(`The image is smaller than ${MIN_EDGE} px, too small to mark.`, "too_small");
  const probe = await renderMark(s, size, "dark");
  const placement = place(s, size, probe, scaleRects(protect, master, size));
  const colour = bandColour(frames, placement);
  const banded = frames.map((f) => withBand(f, placement, colour));
  const markBox = box(placement, probe);
  const sample = [banded[0]!, banded[Math.floor(banded.length / 2)]!, banded[banded.length - 1]!];
  const tone = toneOf(sample, markBox);
  const mark = await renderMark(s, size, tone);
  const sharp = (await import("sharp")).default;
  const out: Raw[] = [];
  for (const f of banded) {
    const { data, info } = await sharp(f.data, { raw: { width: f.width, height: f.height, channels: 4 } })
      .composite([{ input: mark.png, left: placement.left, top: placement.top }])
      .raw()
      .toBuffer({ resolveWithObject: true });
    out.push({ data, width: info.width, height: info.height });
  }
  return { banded, out, placement, tone, mark, markBox, size: placedSize(size, placement) };
}

export function transformOf(master: Size, size: Size, r: { placement: Placement; tone: Tone }, format: string): string[] {
  const t: string[] = [];
  if (size.width !== master.width || size.height !== master.height) t.push(`resize:${master.width}x${master.height}->${size.width}x${size.height}`);
  if (r.placement.band) t.push(`band:${r.placement.band.edge}:${r.placement.band.height}`);
  t.push(`mark:${r.placement.position}:${r.placement.left},${r.placement.top}:${r.tone}`, format);
  return t;
}

/** SVG masters (charts, terminal captures) are rasterised with the bundled fonts, sharp enough for a 2000 px copy. */
const SVG_LONG_EDGE = 2000;

export async function deriveStill(master: Buffer, s: BrandSettings, opts: DeriveOptions): Promise<Derived> {
  const sharp = (await import("sharp")).default;
  const meta = await sharp(master).metadata();
  if ((meta.pages ?? 1) > 1) return deriveGif(master, s, opts);
  assertApplies(s, "image");
  if (!meta.width || !meta.height) throw new BrandError("The image could not be read.", "unreadable");
  const vector = meta.format === "svg";
  const density = vector ? Math.min(288, Math.max(72, Math.round((72 * SVG_LONG_EDGE) / Math.max(meta.width, meta.height)))) : undefined;
  // Protected areas come in the master's own units (SVG user units for a vector master).
  const units = { width: meta.width, height: meta.height };
  const full = vector ? { width: Math.round((meta.width * density!) / 72), height: Math.round((meta.height * density!) / 72) } : units;
  const size = target(opts.variant, full);
  const source = vector ? sharp(master, { density }).flatten({ background: "#ffffff" }) : sharp(master);
  const { data, info } = await source
    .resize({ width: size.width, height: size.height, fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const r = await markFrames(s, [{ data, width: info.width, height: info.height }], units, opts.protect ?? []);
  const check = checkFrame(0, r.banded[0]!, r.out[0]!, r.markBox, 0);
  if (!markPresent(check, 0)) throw new BrandError("The mark did not land cleanly, so no copy was made.", "verify_failed");
  let img = sharp(r.out[0]!.data, { raw: { width: r.size.width, height: r.size.height, channels: 4 } });
  if (!meta.hasAlpha && !vector) img = img.removeAlpha();
  const bytes = await img.png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  return {
    bytes,
    sha256: sha256(bytes),
    contentType: "image/png",
    width: r.size.width,
    height: r.size.height,
    frames: 1,
    placement: r.placement,
    tone: r.tone,
    fontPx: r.mark.fontPx,
    transform: [...(vector ? [`rasterise:svg@${density}dpi`] : []), ...transformOf(full, size, r, "png")],
    verification: { ok: true, frames: 1, checks: [check] },
  };
}

export async function deriveGif(master: Buffer, s: BrandSettings, opts: DeriveOptions): Promise<Derived> {
  assertApplies(s, "gif");
  const sharp = (await import("sharp")).default;
  const meta = await sharp(master, { animated: true }).metadata();
  const pages = meta.pages ?? 1;
  const pageHeight = meta.pageHeight ?? meta.height ?? 0;
  if (!meta.width || !pageHeight) throw new BrandError("The animation could not be read.", "unreadable");
  if (pages > MAX_GIF_FRAMES || meta.width * pageHeight * pages > MAX_GIF_PIXELS) throw new BrandError("The animation is too long to mark.", "too_large");
  const full = { width: meta.width, height: pageHeight };
  const size = target(opts.variant, full);
  const frames: Raw[] = [];
  for (let i = 0; i < pages; i++) {
    const { data, info } = await sharp(master, { page: i })
      .resize({ width: size.width, height: size.height, fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    frames.push({ data, width: info.width, height: info.height });
  }
  const r = await markFrames(s, frames, full, opts.protect ?? []);
  const encoded = await Promise.all(r.out.map((f) => sharp(f.data, { raw: { width: f.width, height: f.height, channels: 4 } }).png().toBuffer()));
  const delay = meta.delay && meta.delay.length === pages ? meta.delay : Array<number>(pages).fill(100);
  const bytes = await sharp(encoded, { join: { animated: true } })
    .gif({ delay, loop: meta.loop ?? 0, dither: 0, effort: 7 })
    .toBuffer();
  // Read the GIF back and check every frame, first and last included.
  const checks: FrameCheck[] = [];
  for (let i = 0; i < pages; i++) {
    const back = await sharp(bytes, { page: i }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const c = checkFrame(i, r.banded[i]!, { data: back.data, width: back.info.width, height: back.info.height }, r.markBox, GIF_TOLERANCE);
    if (!markPresent(c, GIF_MAX_CHANGED)) throw new BrandError(`The mark did not land cleanly on frame ${i + 1}, so no copy was made.`, "verify_failed");
    checks.push(c);
  }
  return {
    bytes,
    sha256: sha256(bytes),
    contentType: "image/gif",
    width: r.size.width,
    height: r.size.height,
    frames: pages,
    placement: r.placement,
    tone: r.tone,
    fontPx: r.mark.fontPx,
    transform: transformOf(full, size, r, `gif:${pages}`),
    verification: { ok: true, frames: pages, checks },
  };
}
