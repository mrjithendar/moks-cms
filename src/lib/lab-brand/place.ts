import type { Position, BrandSettings } from "./settings";
import type { Size } from "./mark";

/**
 * Where the mark goes (KAN-195, KAN-197): the configured corner, inset by the edge padding, unless that would cover
 * an area the capture marked as one to keep clear (a command, an error, a caption, a chart axis or label). Then the
 * other corners are tried in turn. If every corner covers something, a band is added below (or above, for a top
 * position) the frame and the mark sits in the band, so the mark never hides technical information.
 */

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Placement {
  left: number;
  top: number;
  position: Position;
  /** Rows added to the frame to make room for the mark, when no corner was clear. */
  band: { edge: "top" | "bottom"; height: number } | null;
}

const ORDER: Record<Position, Position[]> = {
  "bottom-right": ["bottom-right", "bottom-left", "top-right", "top-left"],
  "bottom-left": ["bottom-left", "bottom-right", "top-left", "top-right"],
  "top-right": ["top-right", "top-left", "bottom-right", "bottom-left"],
  "top-left": ["top-left", "top-right", "bottom-left", "bottom-right"],
};

export function padPx(s: BrandSettings, frame: Size): number {
  return Math.max(4, Math.round(Math.min(frame.width, frame.height) * s.padding));
}

export const overlaps = (a: Rect, b: Rect) =>
  a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

function corner(pos: Position, frame: Size, mark: Size, pad: number): Rect {
  const left = pos.endsWith("right") ? frame.width - mark.width - pad : pad;
  const top = pos.startsWith("bottom") ? frame.height - mark.height - pad : pad;
  return { left, top, width: mark.width, height: mark.height };
}

/** Scale areas given in the master's pixels to a derivative's pixels. */
export function scaleRects(rects: readonly Rect[], from: Size, to: Size): Rect[] {
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  return rects.map((r) => ({
    left: Math.floor(r.left * sx),
    top: Math.floor(r.top * sy),
    width: Math.ceil(r.width * sx) + 1,
    height: Math.ceil(r.height * sy) + 1,
  }));
}

export function place(s: BrandSettings, frame: Size, mark: Size, protect: readonly Rect[] = []): Placement {
  const pad = padPx(s, frame);
  const fits = mark.width + pad * 2 <= frame.width && mark.height + pad * 2 <= frame.height;
  if (fits) {
    for (const pos of ORDER[s.position]) {
      const r = corner(pos, frame, mark, pad);
      if (!protect.some((p) => overlaps(r, p))) return { left: r.left, top: r.top, position: pos, band: null };
    }
  }
  const edge = s.position.startsWith("top") ? "top" : "bottom";
  const height = mark.height + pad * 2;
  const left = s.position.endsWith("right") ? Math.max(0, frame.width - mark.width - pad) : Math.min(pad, Math.max(0, frame.width - mark.width));
  const top = edge === "top" ? pad : frame.height + pad;
  return { left, top, position: s.position, band: { edge, height } };
}

/** The frame size once the band (if any) is added. */
export function placedSize(frame: Size, p: Placement): Size {
  return { width: frame.width, height: frame.height + (p.band?.height ?? 0) };
}
