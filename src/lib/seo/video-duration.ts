/**
 * Video durations (D-133), with no imports so the editor can check a duration= as the author types it. JSON-LD takes
 * ISO 8601 (PT1M30S); Google's video sitemap takes whole seconds, 1 to 28,800.
 */

/** Google's video sitemap accepts 1–28,800 seconds (8 hours); the directive takes the same range. */
export const MAX_VIDEO_SECONDS = 28_800;

/** Why a duration= is refused (the editor, the save and the content audit say the same). */
export const DURATION_HINT = "an ISO 8601 duration such as PT1M30S (hours, minutes and whole seconds, up to 8 hours)";

/**
 * ISO 8601 duration → seconds: "PT1M30S" → 90. Only the time part (hours, minutes, whole seconds), 1 s to 8 hours;
 * anything else (1:30, 90, PT1.5S, P1D) is null.
 */
export function parseVideoDuration(raw: string | null | undefined): number | null {
  const m = /^PT(?=\d)(?:(\d{1,5})H)?(?:(\d{1,6})M)?(?:(\d{1,8})S)?$/.exec((raw ?? "").trim().toUpperCase());
  if (!m) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds >= 1 && seconds <= MAX_VIDEO_SECONDS ? seconds : null;
}

/** Seconds → normalised ISO 8601 duration: 90 → "PT1M30S", 3600 → "PT1H". */
export function isoDuration(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}${r || (!h && !m) ? `${r}S` : ""}`;
}
