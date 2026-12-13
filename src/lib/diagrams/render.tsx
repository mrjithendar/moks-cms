import "server-only";
import { drawioSvg, layoutDrawio, textWidth, type DrawioModel, type TextBlock } from "./drawio";

/**
 * The PNG of a checked draw.io diagram (D-209), drawn the way the site's infographics are (lib/infographics/render.tsx):
 * next/og, which lays out with Satori and rasterises with sharp, so no new dependency and no Electron. The shapes and
 * arrows are the diagram's own SVG (drawio.ts drawioSvg, without text) as the background; every label is drawn on top
 * by Satori in its bundled font, line by line exactly as drawio.ts wrapped it, so the words need no installed font.
 */

/** Fixed drawing scale: small diagrams are drawn at twice their size for sharp text, large ones kept within the cap. */
const TARGET_WIDTH = 1600;
const MAX_SIDE = 4000;

export class DiagramRenderError extends Error {}

export function pngScale(width: number, height: number): number {
  const s = Math.min(2, Math.max(1, TARGET_WIDTH / width));
  return Math.min(s, MAX_SIDE / width, MAX_SIDE / height);
}

function Label({ t, s }: { t: TextBlock; s: number }) {
  return (
    <>
      {t.lines.map((line, i) => {
        // Wider than the estimate so Satori never wraps a line again; centred on the same point.
        const w = Math.max(t.width, textWidth(line, t.fontSize) * 1.4 + 8) * s;
        const cx = (t.x + t.width / 2) * s;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: cx - w / 2,
              top: (t.y + i * t.lineHeight) * s,
              width: w,
              height: t.lineHeight * s,
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              fontSize: t.fontSize * s,
              lineHeight: 1,
              color: t.color,
              fontStyle: t.italic ? "italic" : "normal",
              whiteSpace: "nowrap",
            }}
          >
            {line}
          </div>
        );
      })}
    </>
  );
}

/** PNG bytes and size. Throws DiagramRenderError when next/og cannot draw it. */
export async function renderDrawioPng(model: DrawioModel): Promise<{ png: Buffer; width: number; height: number }> {
  const { ImageResponse } = await import("next/og");
  const layout = layoutDrawio(model);
  const s = pngScale(layout.width, layout.height);
  const width = Math.round(layout.width * s);
  const height = Math.round(layout.height * s);
  const svg = drawioSvg(model, { text: false, layout });
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  try {
    const res = new ImageResponse(
      (
        <div style={{ display: "flex", position: "relative", width, height, background: "#ffffff" }}>
          {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- next/og draws this, no browser */}
          <img src={src} width={width} height={height} style={{ position: "absolute", left: 0, top: 0 }} />
          {layout.texts.map((t, i) => (
            <Label key={i} t={t} s={s} />
          ))}
        </div>
      ),
      { width, height },
    );
    const png = Buffer.from(await res.arrayBuffer());
    if (!png.length) throw new Error("empty image");
    return { png, width, height };
  } catch (e) {
    throw new DiagramRenderError(`The diagram could not be drawn: ${(e as Error).message}`.slice(0, 300));
  }
}
