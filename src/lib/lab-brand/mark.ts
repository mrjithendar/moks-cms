import path from "node:path";
import type { BrandSettings } from "./settings";

/**
 * Draws the MOKS-Labs mark (KAN-195, D-430) for one frame size: ">_ MOKS-Labs" (and the optional attribution) in the
 * bundled Inter SemiBold, on a subtle translucent rounded plate, with the whole mark at the configured opacity. The
 * lettering adapts to what is under it: on a light background it is near-black on a pale plate, on a dark background
 * near-white on a dark plate. The size follows the frame, so a thumbnail and a 4K capture carry the same proportion.
 */

export type Tone = "light" | "dark";
export interface Size {
  width: number;
  height: number;
}
export interface Mark {
  png: Buffer;
  width: number;
  height: number;
  fontPx: number;
}

export const FONT_FILE = path.join(process.cwd(), "src", "lib", "lab-brand", "fonts", "Inter-SemiBold.otf");
const MIN_PX = 9;
const MAX_PX = 56;

/** The letter height for a frame: about 1.8 % of the frame's long edge on a 16:9 basis, times the size setting. */
export function fontPx(s: BrandSettings, frame: Size): number {
  const basis = Math.min(frame.width, Math.round(frame.height * (16 / 9)));
  const px = Math.round(basis * 0.018 * s.size);
  return Math.max(MIN_PX, Math.min(MAX_PX, px));
}

/** The text the mark shows. Pango markup is escaped; the settings schema already limits the characters. */
export function markLabel(s: BrandSettings): string {
  const parts = [`${s.icon === "terminal" ? ">_ " : ""}${s.text}`];
  if (s.attribution.enabled) parts.push(s.attribution.text);
  return parts.join("  ·  ");
}

const escape = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const COLOURS: Record<Tone, { text: string; plate: string; plateAlpha: number }> = {
  // light background: dark lettering on a pale plate
  light: { text: "#141414", plate: "#ffffff", plateAlpha: 0.6 },
  // dark background: light lettering on a dark plate
  dark: { text: "#f5f5f5", plate: "#0b0b0b", plateAlpha: 0.55 },
};

export async function renderMark(s: BrandSettings, frame: Size, tone: Tone): Promise<Mark> {
  const sharp = (await import("sharp")).default;
  const px = fontPx(s, frame);
  const c = COLOURS[tone];
  const text = await sharp({
    text: {
      text: `<span foreground="${c.text}">${escape(markLabel(s))}</span>`,
      font: `Inter SemiBold ${px}`,
      fontfile: FONT_FILE,
      rgba: true,
      dpi: 72,
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
  let logo: { png: Buffer; width: number; height: number } | null = null;
  if (s.logo) {
    const h = Math.max(8, Math.round(px * 1.15));
    const out = await sharp(Buffer.from(s.logo.base64, "base64"), { density: 144 })
      .resize({ height: h, fit: "inside" })
      .png()
      .toBuffer({ resolveWithObject: true });
    logo = { png: out.data, width: out.info.width, height: out.info.height };
  }
  const padX = Math.round(px * 0.55);
  const padY = Math.round(px * 0.32);
  const gap = logo ? Math.round(px * 0.4) : 0;
  const innerH = Math.max(text.info.height, logo?.height ?? 0);
  const width = padX * 2 + (logo ? logo.width + gap : 0) + text.info.width;
  const height = padY * 2 + innerH;
  const radius = Math.round(Math.min(height / 2, px * 0.45));
  const plate = s.backing
    ? `<rect x="0" y="0" width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="${c.plate}" fill-opacity="${c.plateAlpha}"/>`
    : "";
  const base = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${plate}</svg>`);
  const layers: { input: Buffer; left: number; top: number }[] = [];
  if (logo) layers.push({ input: logo.png, left: padX, top: padY + Math.round((innerH - logo.height) / 2) });
  layers.push({ input: text.data, left: padX + (logo ? logo.width + gap : 0), top: padY + Math.round((innerH - text.info.height) / 2) });
  const composed = await sharp(base, { density: 72 }).ensureAlpha().composite(layers).png().toBuffer();
  // Apply the opacity to every pixel of the mark: keep the colour, scale the alpha.
  const { data, info } = await sharp(composed).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i]! * s.opacity);
  const png = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  return { png, width: info.width, height: info.height, fontPx: px };
}
