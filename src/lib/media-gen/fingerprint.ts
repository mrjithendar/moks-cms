/**
 * Near-duplicate images across articles (Phase 09, D-348). A difference hash (dHash): the image in grey, 9×8 pixels,
 * one bit per neighbouring pair (is the left one brighter?), 64 bits as 16 hex digits. Re-encoding, resizing and small
 * colour changes keep the hash within a few bits; a different picture lands about 32 bits away. Deterministic, no model.
 */

/** Hashes this many bits apart or fewer are the same picture for a reader (Hamming distance of 64-bit dHashes). */
export const NEAR_DUPLICATE_BITS = 6;

/** dHash of an image file (PNG, JPEG, WebP, GIF, AVIF), or null when it cannot be read as an image. */
export async function imageFingerprint(bytes: Buffer): Promise<string | null> {
  try {
    const sharp = (await import("sharp")).default;
    const { data } = await sharp(bytes, { failOn: "none" }).grayscale().resize(9, 8, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
    return dhashOf(data, 9, 8);
  } catch {
    return null;
  }
}

/** The 64-bit difference hash of a 9×8 grey image (row-major bytes), as 16 hex digits (pure). */
export function dhashOf(grey: Uint8Array, width = 9, height = 8): string {
  let bits = 0n;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      bits = (bits << 1n) | (grey[y * width + x]! > grey[y * width + x + 1]! ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, "0");
}

/** Bits that differ between two hashes (pure); 64 when either is not a hash. */
export function hammingDistance(a: string, b: string): number {
  if (!/^[0-9a-f]{16}$/.test(a) || !/^[0-9a-f]{16}$/.test(b)) return 64;
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

/** The closest of `others` to `hash` within NEAR_DUPLICATE_BITS (pure), or null. */
export function nearestDuplicate<T extends { fingerprint: string }>(hash: string, others: readonly T[], maxBits = NEAR_DUPLICATE_BITS): (T & { distance: number }) | null {
  let best: (T & { distance: number }) | null = null;
  for (const o of others) {
    const d = hammingDistance(hash, o.fingerprint);
    if (d <= maxBits && (!best || d < best.distance)) best = { ...o, distance: d };
  }
  return best;
}
