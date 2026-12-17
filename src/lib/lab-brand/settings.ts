import { createHash } from "node:crypto";
import { z } from "zod";
import { svgFindings } from "@/lib/lab-experiments/media/safety";
import { canonicalJson } from "@/lib/lab-experiments/spec";

/**
 * MOKS-Labs branding settings (KAN-195 pipeline, KAN-197 settings, D-430). One versioned record decides how every
 * published Lab visual is marked. The defaults are the ticket's: the text MOKS-Labs after a terminal >_ icon, Inter
 * SemiBold, adaptive light or dark lettering on a subtle translucent backing, 45 % opacity, bottom-right, 2 % edge
 * padding, sized to the frame, jithendar.com attribution off. The font is fixed (bundled Inter SemiBold).
 */

export const BRAND_VERSION = "moks-labs-brand/v1";
export const POSITIONS = ["bottom-right", "bottom-left", "top-right", "top-left"] as const;
export type Position = (typeof POSITIONS)[number];
export const FONT = { family: "Inter", weight: "SemiBold" } as const;

const HEX64 = /^[0-9a-f]{64}$/;
const LOGO_MAX_BYTES = 256 * 1024;

export const logoInput = z
  .object({
    type: z.enum(["svg", "png"]),
    base64: z.string().min(8).max(Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 4),
  })
  .strict();

export const brandSettings = z
  .object({
    enabled: z.boolean(),
    text: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[\p{L}\p{N} ._-]+$/u, "Letters, digits, spaces, dots, dashes and underscores only."),
    icon: z.enum(["terminal", "none"]),
    attribution: z.object({ enabled: z.boolean(), text: z.string().trim().min(3).max(60).regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/i) }).strict(),
    position: z.enum(POSITIONS),
    /** Opacity of the whole mark, 0.2 to 0.9. */
    opacity: z.number().min(0.2).max(0.9),
    /** Scale on the responsive default size, 0.5 to 2. */
    size: z.number().min(0.5).max(2),
    /** Edge padding as a share of the frame, 1 % to 6 %. */
    padding: z.number().min(0.01).max(0.06),
    /** Subtle translucent plate behind the lettering. */
    backing: z.boolean(),
    logo: z.object({ type: z.enum(["svg", "png"]), base64: z.string(), sha256: z.string().regex(HEX64) }).strict().nullable(),
    /** Which kinds of output are marked: stills, video clips, animated GIFs. */
    apply: z.object({ image: z.boolean(), video: z.boolean(), gif: z.boolean() }).strict(),
  })
  .strict();
export type BrandSettings = z.infer<typeof brandSettings>;

export const DEFAULT_BRAND: BrandSettings = {
  enabled: true,
  text: "MOKS-Labs",
  icon: "terminal",
  attribution: { enabled: false, text: "jithendar.com" },
  position: "bottom-right",
  opacity: 0.45,
  size: 1,
  padding: 0.02,
  backing: true,
  logo: null,
  apply: { image: true, video: true, gif: true },
};

/** The digest of a settings record: what a derivative records, and what makes regeneration idempotent. */
export function brandDigest(s: BrandSettings): string {
  return createHash("sha256").update(`${BRAND_VERSION}\n${canonicalJson(s)}`).digest("hex");
}

export class BrandError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/**
 * Check an uploaded logo. An SVG must pass the media SVG check (no script, handler, embedded document, outside
 * reference or entity); a PNG must really be a PNG with transparency. Both at most 256 KiB and 1024 px.
 */
export async function sanitiseLogo(raw: z.input<typeof logoInput>): Promise<NonNullable<BrandSettings["logo"]>> {
  const input = logoInput.parse(raw);
  const bytes = Buffer.from(input.base64, "base64");
  if (bytes.length === 0 || bytes.length > LOGO_MAX_BYTES) throw new BrandError(`The logo must be 1 byte to ${LOGO_MAX_BYTES / 1024} KiB.`, "logo_size");
  const sharp = (await import("sharp")).default;
  if (input.type === "svg") {
    const text = bytes.toString("utf8");
    if (!/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) throw new BrandError("The logo is not an SVG.", "logo_type");
    const findings = svgFindings(text);
    if (findings.length) throw new BrandError(`The SVG logo is unsafe: ${findings.map((f) => f.code).join(", ")}.`, "logo_unsafe");
  } else if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new BrandError("The logo is not a PNG.", "logo_type");
  }
  const meta = await sharp(bytes, { density: 72 })
    .metadata()
    .catch(() => null);
  if (!meta?.width || !meta.height) throw new BrandError("The logo could not be read.", "logo_unreadable");
  if (meta.width > 1024 || meta.height > 1024) throw new BrandError("The logo must be at most 1024 px on each side.", "logo_dimensions");
  if (input.type === "png" && !meta.hasAlpha) throw new BrandError("A PNG logo needs a transparent background.", "logo_no_alpha");
  return { type: input.type, base64: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") };
}
