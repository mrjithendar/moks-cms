/** Readable units for number settings (runtime settings' `scale`): pure, so forms and tests can use it anywhere. */
type Scaled = { scale?: { factor: number; unit: string } };

/** A stored number in the field's shown unit ("2097152" → "2" for MB); other fields unchanged. */
export function toShown(f: Scaled, stored: string): string {
  if (!f.scale || stored.trim() === "" || !Number.isFinite(Number(stored))) return stored;
  return String(Math.round((Number(stored) / f.scale.factor) * 10000) / 10000);
}

/** A number entered in the shown unit, back in the stored unit (a whole number); other fields unchanged. */
export function toStored(f: Scaled, shown: string): string {
  if (!f.scale || shown.trim() === "" || !Number.isFinite(Number(shown))) return shown;
  return String(Math.round(Number(shown) * f.scale.factor));
}

/**
 * A whole UTC hour as the site's local time, for the hint beside an "Hour (UTC)" field: "21:00 UTC is 02:30 IST
 * (Asia/Kolkata), the next day". Computed for `on` (today), so a daylight-saving zone shows today's offset.
 */
export function utcHourHint(hourUtc: number, timeZone: string, on: Date = new Date()): string {
  if (!Number.isInteger(hourUtc) || hourUtc < 0 || hourUtc > 23) return "";
  const at = new Date(Date.UTC(on.getUTCFullYear(), on.getUTCMonth(), on.getUTCDate(), hourUtc));
  let local: string, zone: string, localDay: string;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    local = `${get("hour")}:${get("minute")}`;
    zone = get("timeZoneName");
    localDay = `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return "";
  }
  const utc = `${String(hourUtc).padStart(2, "0")}:00 UTC`;
  if (timeZone === "UTC" || timeZone === "Etc/UTC") return utc;
  const utcDay = at.toISOString().slice(0, 10);
  const shift = localDay > utcDay ? ", the next day" : localDay < utcDay ? ", the day before" : "";
  return `${utc} is ${local} ${zone} (${timeZone})${shift}.`;
}
