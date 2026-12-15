import { addLocalDays, zonedParts, zonedToUtc, zonedWeekStart } from "./zoned";

/**
 * Publication slots for the editorial calendar (D-148): pure, so the scheduling rules are tested without a database.
 * Every limit is the admin's (Editorial → Editorial Settings → Publishing → Publishing → Publishing policy and approval (the slots and limits are in Ranking and Scheduling → Publication slots and limits)); null means no limit.
 */
export type SlotRules = {
  /** The site's time zone: days, weeks and publishing times are local to it. */
  tz: string;
  /** At most this many publications on one local day. */
  perDay: number | null;
  /** At most this many publications in one local week (Monday to Sunday). */
  perWeek: number | null;
  /** At least this many minutes between two publications. */
  minGapMinutes: number | null;
  /** Publishing times of day (HH:MM, local). Empty: any time. */
  times: string[];
  /** A day that is out for this item for another reason (e.g. a topic of the same category already that day). */
  dayBlocked?: (localDate: string) => boolean;
};

/** How far ahead a slot is looked for before the item is reported as having none. */
export const SLOT_HORIZON_DAYS = 90;

const sameDay = (tz: string, day: string) => (t: Date) => zonedParts(t, tz).date === day;
const sameWeek = (tz: string, week: string) => (t: Date) => zonedWeekStart(t, tz) === week;

/** Why `at` does not fit next to the `taken` publication times, or null when it fits. */
export function conflictAt(at: Date, taken: readonly Date[], rules: SlotRules): "day" | "week" | "gap" | null {
  const { tz } = rules;
  if (rules.perWeek !== null && taken.filter(sameWeek(tz, zonedWeekStart(at, tz))).length >= rules.perWeek) return "week";
  if (rules.perDay !== null && taken.filter(sameDay(tz, zonedParts(at, tz).date)).length >= rules.perDay) return "day";
  if (rules.dayBlocked?.(zonedParts(at, tz).date)) return "day";
  if (rules.minGapMinutes !== null) {
    const gap = rules.minGapMinutes * 60_000;
    if (taken.some((t) => Math.abs(t.getTime() - at.getTime()) < gap)) return "gap";
  }
  return null;
}

/**
 * The earliest publication time at or after `earliest` that fits the rules: on one of the publishing times when any
 * are set, otherwise at `earliest` itself or, when that is too close to another publication, right after its gap. A
 * full day moves to the next day (a full week to the next week) at the same time of day. null when nothing fits
 * within `horizonDays`.
 */
export function findSlot(earliest: Date, taken: readonly Date[], rules: SlotRules, horizonDays = SLOT_HORIZON_DAYS): Date | null {
  const { tz } = rules;
  const end = earliest.getTime() + horizonDays * 86_400_000;
  const times = [...new Set(rules.times)].sort();
  if (times.length) {
    let day = zonedParts(earliest, tz).date;
    for (let i = 0; i <= horizonDays + 1; i++, day = addLocalDays(day, 1)) {
      for (const t of times) {
        const at = zonedToUtc(day, t, tz);
        if (at.getTime() < earliest.getTime()) continue;
        if (at.getTime() > end) return null;
        if (!conflictAt(at, taken, rules)) return at;
      }
    }
    return null;
  }
  const timeOfDay = zonedParts(earliest, tz).time;
  let at = earliest;
  for (let guard = 0; guard < 10_000 && at.getTime() <= end; guard++) {
    const conflict = conflictAt(at, taken, rules);
    if (!conflict) return at;
    if (conflict === "week") at = zonedToUtc(addLocalDays(zonedWeekStart(at, tz), 7), timeOfDay, tz);
    else if (conflict === "day") at = zonedToUtc(addLocalDays(zonedParts(at, tz).date, 1), timeOfDay, tz);
    else {
      const gap = rules.minGapMinutes! * 60_000;
      const last = Math.max(...taken.filter((t) => Math.abs(t.getTime() - at.getTime()) < gap).map((t) => t.getTime()));
      at = new Date(last + gap);
    }
  }
  return null;
}
