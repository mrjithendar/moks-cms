/**
 * Wall-clock time in a named IANA time zone, without a date library: the editorial calendar works in the site's time
 * zone (site.json `timeZone`, Asia/Kolkata for jithendar.com), which may observe daylight saving.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short" });
    formatters.set(tz, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export type ZonedParts = { date: string; time: string; seconds: number; isoWeekday: number };

/** The local date (YYYY-MM-DD), time (HH:MM), seconds and ISO weekday (Monday 1 … Sunday 7) of `at` in `tz`. */
export function zonedParts(at: Date, tz: string): ZonedParts {
  const parts = Object.fromEntries(formatter(tz).formatToParts(at).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, seconds: Number(parts.second), isoWeekday: WEEKDAYS[parts.weekday ?? "Mon"] ?? 1 };
}

/** Milliseconds `tz` is ahead of UTC at the instant `at`. */
function offsetAt(at: Date, tz: string): number {
  const p = zonedParts(at, tz);
  const asUtc = Date.parse(`${p.date}T${p.time}:${String(p.seconds).padStart(2, "0")}Z`);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The instant at which the clocks in `tz` show `date` `time` (HH:MM). Around a daylight-saving change (a skipped or
 * repeated hour) the earlier of the two candidate instants is used.
 */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const naive = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(naive)) throw new Error(`Not a local date and time: ${date} ${time}`);
  let guess = naive - offsetAt(new Date(naive), tz);
  const second = naive - offsetAt(new Date(guess), tz);
  if (second !== guess) guess = Math.min(guess, second);
  return new Date(guess);
}

/** Monday (YYYY-MM-DD) of the local week that holds `at` in `tz`. */
export function zonedWeekStart(at: Date, tz: string): string {
  const p = zonedParts(at, tz);
  const d = new Date(`${p.date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (p.isoWeekday - 1));
  return d.toISOString().slice(0, 10);
}

/** `date` (YYYY-MM-DD) plus `days`. */
export function addLocalDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A time zone name the runtime knows, or null. */
export function validTimeZone(tz: string | null | undefined): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}
