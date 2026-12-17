import type { Tone } from "./mark";
import type { Rect } from "./place";

/** Raw RGBA frames, and the two pixel checks the pipeline needs: the tone under the mark, and proof of the mark. */
export interface Raw {
  data: Buffer;
  width: number;
  height: number;
}

/** Light or dark, from the mean luminance of a region (Rec. 709 weights). */
export function toneOf(frames: readonly Raw[], r: Rect): Tone {
  let sum = 0;
  let n = 0;
  for (const f of frames) {
    const x1 = Math.max(0, r.left);
    const y1 = Math.max(0, r.top);
    const x2 = Math.min(f.width, r.left + r.width);
    const y2 = Math.min(f.height, r.top + r.height);
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        const i = (y * f.width + x) * 4;
        sum += 0.2126 * f.data[i]! + 0.7152 * f.data[i + 1]! + 0.0722 * f.data[i + 2]!;
        n++;
      }
    }
  }
  return n && sum / n >= 140 ? "light" : "dark";
}

export interface FrameCheck {
  frame: number;
  /** Mean absolute channel change inside the mark's box. */
  inside: number;
  /** Largest channel change anywhere outside the mark's box. */
  outsideMax: number;
  /** Share of pixels outside the box that changed by more than the tolerance. */
  outsideChanged: number;
}

/**
 * Compare a frame before and after marking. The mark is there if the box changed visibly; nothing else was touched if
 * the rest is unchanged (exactly, for PNG; within the GIF palette's rounding for GIF).
 */
export function checkFrame(frame: number, before: Raw, after: Raw, box: Rect, tolerance: number): FrameCheck {
  if (before.width !== after.width || before.height !== after.height) throw new Error("frame sizes differ");
  let inside = 0;
  let insideN = 0;
  let outsideMax = 0;
  let changed = 0;
  let outsideN = 0;
  for (let y = 0; y < before.height; y++) {
    for (let x = 0; x < before.width; x++) {
      const i = (y * before.width + x) * 4;
      const d = Math.max(
        Math.abs(before.data[i]! - after.data[i]!),
        Math.abs(before.data[i + 1]! - after.data[i + 1]!),
        Math.abs(before.data[i + 2]! - after.data[i + 2]!),
      );
      const inBox = x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;
      if (inBox) {
        inside += d;
        insideN++;
      } else {
        outsideN++;
        if (d > outsideMax) outsideMax = d;
        if (d > tolerance) changed++;
      }
    }
  }
  return { frame, inside: insideN ? inside / insideN : 0, outsideMax, outsideChanged: outsideN ? changed / outsideN : 0 };
}

export const MIN_INSIDE = 3;
export const markPresent = (c: FrameCheck, maxChanged: number) => c.inside >= MIN_INSIDE && c.outsideChanged <= maxChanged;
