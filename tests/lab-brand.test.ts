import { describe, expect, it } from "vitest";
import sharp, { type OverlayOptions } from "sharp";
import { DEFAULT_BRAND, brandDigest, brandSettings, sanitiseLogo, BrandError, type BrandSettings } from "@/lib/lab-brand/settings";
import { deriveStill, deriveGif, VARIANT_NAMES } from "@/lib/lab-brand/derive";
import { fontPx, markLabel, renderMark } from "@/lib/lab-brand/mark";
import { place } from "@/lib/lab-brand/place";

// Synthetic Lab visuals (KAN-195, KAN-215, D-430): a dark terminal, a light browser page, a chart, a desktop, a GIF.
async function solid(width: number, height: number, rgb: [number, number, number], extra: OverlayOptions[] = []) {
  return sharp({ create: { width, height, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } })
    .composite(extra)
    .png()
    .toBuffer();
}
const textBlock = (w: number, h: number, colour: string) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${colour}"/></svg>`);

async function gif(frames: number, width = 320, height = 200) {
  const pngs = [];
  for (let i = 0; i < frames; i++) pngs.push(await solid(width, height, [20 + i * 10, 30, 40], [{ input: textBlock(40, 20, "#7fdc7f"), left: 10 + i * 8, top: 20 }]));
  return sharp(pngs, { join: { animated: true } }).gif({ delay: Array(frames).fill(80), loop: 0 }).toBuffer();
}

const media = {
  terminal: () => solid(1280, 720, [18, 18, 18], [{ input: textBlock(600, 24, "#e0e0e0"), left: 20, top: 20 }]),
  desktop: () => solid(1920, 1080, [40, 70, 120]),
  browser: () => solid(1440, 900, [250, 250, 250], [{ input: textBlock(900, 40, "#202020"), left: 40, top: 80 }]),
  console: () => solid(1600, 1000, [242, 243, 245]),
  chart: () => solid(1200, 800, [255, 255, 255], [{ input: textBlock(1100, 30, "#333333"), left: 50, top: 760 }]),
  diagram: () => solid(1000, 1000, [255, 255, 255]),
};

describe("MOKS-Labs watermark settings", () => {
  it("defaults to the ticket's branding", () => {
    expect(brandSettings.parse(DEFAULT_BRAND)).toEqual(DEFAULT_BRAND);
    expect(markLabel(DEFAULT_BRAND)).toBe(">_ MOKS-Labs");
    expect(DEFAULT_BRAND.position).toBe("bottom-right");
    expect(DEFAULT_BRAND.opacity).toBe(0.45);
    expect(DEFAULT_BRAND.padding).toBe(0.02);
    expect(markLabel({ ...DEFAULT_BRAND, attribution: { enabled: true, text: "jithendar.com" } })).toBe(">_ MOKS-Labs  ·  jithendar.com");
  });
  it("gives a stable digest that changes with any setting", () => {
    expect(brandDigest(DEFAULT_BRAND)).toBe(brandDigest({ ...DEFAULT_BRAND }));
    expect(brandDigest({ ...DEFAULT_BRAND, opacity: 0.5 })).not.toBe(brandDigest(DEFAULT_BRAND));
  });
  it("rejects markup in the text and out-of-range values", () => {
    expect(brandSettings.safeParse({ ...DEFAULT_BRAND, text: "<b>x</b>" }).success).toBe(false);
    expect(brandSettings.safeParse({ ...DEFAULT_BRAND, opacity: 1 }).success).toBe(false);
    expect(brandSettings.safeParse({ ...DEFAULT_BRAND, attribution: { enabled: true, text: "javascript:alert(1)" } }).success).toBe(false);
  });
  it("rejects unsafe logos and accepts a clean one", async () => {
    const bad = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
    await expect(sanitiseLogo({ type: "svg", base64: bad })).rejects.toThrow(BrandError);
    const ext = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="https://e.org/x.png"/></svg>').toString("base64");
    await expect(sanitiseLogo({ type: "svg", base64: ext })).rejects.toThrow(BrandError);
    await expect(sanitiseLogo({ type: "png", base64: Buffer.from("not a png at all").toString("base64") })).rejects.toThrow(BrandError);
    const opaque = await solid(64, 64, [0, 0, 0]);
    await expect(sanitiseLogo({ type: "png", base64: opaque.toString("base64") })).rejects.toThrow(/transparent/);
    const good = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="12" fill="#3b82f6"/></svg>');
    const logo = await sanitiseLogo({ type: "svg", base64: good.toString("base64") });
    expect(logo.sha256).toMatch(/^[0-9a-f]{64}$/);
    const marked = await renderMark({ ...DEFAULT_BRAND, logo }, { width: 1600, height: 900 }, "dark");
    const plain = await renderMark(DEFAULT_BRAND, { width: 1600, height: 900 }, "dark");
    expect(marked.width).toBeGreaterThan(plain.width);
  });
});

describe("MOKS-Labs watermark on stills", () => {
  for (const [kind, make] of Object.entries(media)) {
    it(`marks a ${kind} capture in every variant, once, without touching anything else`, async () => {
      const master = await make();
      const before = Buffer.from(master);
      for (const variant of VARIANT_NAMES) {
        const d = await deriveStill(master, DEFAULT_BRAND, { variant });
        expect(d.contentType).toBe("image/png");
        expect(d.verification.ok).toBe(true);
        expect(d.verification.checks[0]!.outsideMax).toBe(0);
        expect(d.verification.checks[0]!.inside).toBeGreaterThan(3);
        if (variant === "thumbnail") expect(Math.max(d.width, d.height)).toBe(320);
        if (variant === "download") expect(d.width).toBe((await sharp(master).metadata()).width);
        const meta = await sharp(d.bytes).metadata();
        expect(meta.exif).toBeUndefined();
        expect(meta.xmp).toBeUndefined();
      }
      expect(master.equals(before)).toBe(true); // the master is never written
    });
  }

  it("adapts the lettering to light and dark backgrounds", async () => {
    expect((await deriveStill(await media.terminal(), DEFAULT_BRAND, { variant: "article" })).tone).toBe("dark");
    expect((await deriveStill(await media.console(), DEFAULT_BRAND, { variant: "article" })).tone).toBe("light");
  });

  it("scales the mark with the frame", () => {
    expect(fontPx(DEFAULT_BRAND, { width: 320, height: 180 })).toBeLessThan(fontPx(DEFAULT_BRAND, { width: 1600, height: 900 }));
    expect(fontPx(DEFAULT_BRAND, { width: 3840, height: 2160 })).toBeLessThanOrEqual(56);
  });

  it("regenerating from the master gives the same single-marked bytes", async () => {
    const master = await media.browser();
    const a = await deriveStill(master, DEFAULT_BRAND, { variant: "article" });
    const b = await deriveStill(master, DEFAULT_BRAND, { variant: "article" });
    expect(a.sha256).toBe(b.sha256);
  });

  it("moves the mark off a protected area, and adds a band when every corner is taken", async () => {
    const master = await media.chart();
    const axis = { left: 0, top: 740, width: 1200, height: 60 };
    const moved = await deriveStill(master, DEFAULT_BRAND, { variant: "download", protect: [axis] });
    expect(moved.placement.position.startsWith("top")).toBe(true);
    expect(moved.placement.band).toBeNull();
    const all = [axis, { left: 0, top: 0, width: 1200, height: 80 }];
    const banded = await deriveStill(master, DEFAULT_BRAND, { variant: "download", protect: all });
    expect(banded.placement.band?.edge).toBe("bottom");
    expect(banded.height).toBe(800 + banded.placement.band!.height);
    expect(banded.verification.checks[0]!.outsideMax).toBe(0);
  });

  it("places by the configured corner", () => {
    const frame = { width: 1000, height: 600 };
    const mark = { width: 120, height: 30 };
    expect(place(DEFAULT_BRAND, frame, mark)).toMatchObject({ position: "bottom-right", left: 1000 - 120 - 12, top: 600 - 30 - 12 });
    expect(place({ ...DEFAULT_BRAND, position: "top-left" }, frame, mark)).toMatchObject({ left: 12, top: 12 });
  });

  it("makes no public copy while watermarking is paused", async () => {
    const off: BrandSettings = { ...DEFAULT_BRAND, enabled: false };
    await expect(deriveStill(await media.diagram(), off, { variant: "article" })).rejects.toMatchObject({ code: "paused" });
    await expect(deriveStill(await media.diagram(), { ...DEFAULT_BRAND, apply: { ...DEFAULT_BRAND.apply, image: false } }, { variant: "article" })).rejects.toMatchObject({ code: "paused" });
  });

  it("refuses an image too small to mark", async () => {
    await expect(deriveStill(await solid(60, 40, [0, 0, 0]), DEFAULT_BRAND, { variant: "download" })).rejects.toMatchObject({ code: "too_small" });
  });
});

describe("MOKS-Labs watermark on animated GIFs", () => {
  it("marks every frame, first and last included, and keeps timing and loop", async () => {
    const master = await gif(6);
    const d = await deriveGif(master, DEFAULT_BRAND, { variant: "download" });
    expect(d.contentType).toBe("image/gif");
    expect(d.frames).toBe(6);
    expect(d.verification.checks.map((c) => c.frame)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const c of d.verification.checks) expect(c.inside).toBeGreaterThan(3);
    const meta = await sharp(d.bytes, { animated: true }).metadata();
    expect(meta.pages).toBe(6);
    expect(meta.delay).toEqual(Array(6).fill(80));
    expect(meta.loop).toBe(0);
  });
  it("resizes animations per variant and routes a GIF given as a still", async () => {
    const master = await gif(3, 1200, 800);
    const d = await deriveStill(master, DEFAULT_BRAND, { variant: "preview" });
    expect(d.contentType).toBe("image/gif");
    expect(d.width).toBe(800);
    expect(d.frames).toBe(3);
  });
  it("respects the GIF switch", async () => {
    await expect(deriveGif(await gif(2), { ...DEFAULT_BRAND, apply: { ...DEFAULT_BRAND.apply, gif: false } }, { variant: "download" })).rejects.toMatchObject({ code: "paused" });
  });
});

describe("MOKS-Labs watermark on SVG charts and terminal captures", () => {
  const terminal = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300"><rect width="800" height="300" fill="#0f172a"/><text x="16" y="40" fill="#e2e8f0" font-family="ui-monospace,monospace" font-size="13">$ kubectl get pods -A</text></svg>`,
  );
  const chart = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect x="40" y="40" width="80" height="280" fill="#3b82f6"/><text x="40" y="350" font-family="sans-serif" font-size="12">p95 latency (ms)</text></svg>`);
  it("rasterises the vector master, marks it and records the step", async () => {
    const d = await deriveStill(terminal, DEFAULT_BRAND, { variant: "download" });
    expect(d.contentType).toBe("image/png");
    expect(d.width).toBe(2000);
    expect(d.transform[0]).toMatch(/^rasterise:svg@\d+dpi$/);
    expect(d.tone).toBe("dark");
  });
  it("puts a transparent chart on white and keeps the axis label clear", async () => {
    const axis = { left: 0, top: 330, width: 640, height: 30 };
    const d = await deriveStill(chart, DEFAULT_BRAND, { variant: "article", protect: [axis] });
    expect(d.tone).toBe("light");
    expect(d.placement.position.startsWith("top")).toBe(true);
  });
});
