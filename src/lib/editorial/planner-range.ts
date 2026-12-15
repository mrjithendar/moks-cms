import type { PlannerDay } from "@/components/editorial/workspace/WeeklyPlanner";
import { weekOf } from "@/lib/editorial/workspace";
import { addLocalDays } from "@/lib/editorial/zoned";

const DAY_FMT = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });

/** Saturday or Sunday (the planner tints them). */
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());

/**
 * A week's title, as short as reads clearly: "14–20 Dec 2026", "30 Nov – 6 Dec 2026", "28 Dec 2026 – 3 Jan 2027".
 */
export function weekTitle(start: string, end: string): string {
  if (start.slice(0, 4) !== end.slice(0, 4)) return `${DAY_FMT(start, { day: "numeric", month: "short", year: "numeric" })} – ${DAY_FMT(end, { day: "numeric", month: "short", year: "numeric" })}`;
  if (start.slice(0, 7) !== end.slice(0, 7)) return `${DAY_FMT(start, { day: "numeric", month: "short" })} – ${DAY_FMT(end, { day: "numeric", month: "short", year: "numeric" })}`;
  return `${DAY_FMT(start, { day: "numeric" })}–${DAY_FMT(end, { day: "numeric", month: "short", year: "numeric" })}`;
}

/** The days the planner shows for a week or a month around `anchor` (whole weeks, Monday first), its title and paging. */
export function plannerRange(anchor: string, view: "week" | "month", today: string) {
  const day = (d: string, outside = false): PlannerDay => ({
    date: d,
    weekday: DAY_FMT(d, { weekday: "short" }),
    day: DAY_FMT(d, { day: "numeric", month: "short" }),
    today: d === today,
    past: d < today,
    weekend: isWeekend(d),
    outside,
  });
  if (view === "week") {
    const w = weekOf(anchor);
    return { from: w.start, to: w.end, days: w.days.map((d) => day(d)), title: weekTitle(w.start, w.end), prev: addLocalDays(w.start, -7), next: addLocalDays(w.start, 7) };
  }
  const first = `${anchor.slice(0, 7)}-01`;
  const nextMonth = `${addLocalDays(first, 32).slice(0, 7)}-01`;
  const last = addLocalDays(nextMonth, -1);
  const from = weekOf(first).start;
  const to = weekOf(last).end;
  const days: PlannerDay[] = [];
  for (let d = from; d <= to; d = addLocalDays(d, 1)) days.push(day(d, d.slice(0, 7) !== first.slice(0, 7)));
  return { from, to, days, title: DAY_FMT(first, { month: "long", year: "numeric" }), prev: `${addLocalDays(first, -1).slice(0, 7)}-01`, next: nextMonth };
}
