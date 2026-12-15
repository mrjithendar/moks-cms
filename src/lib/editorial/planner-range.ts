import type { PlannerDay } from "@/components/editorial/workspace/WeeklyPlanner";
import { weekOf } from "@/lib/editorial/workspace";
import { addLocalDays } from "@/lib/editorial/zoned";

const DAY_FMT = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });

/** The days the planner shows for a week or a month around `anchor` (whole weeks, Monday first), its title and paging. */
export function plannerRange(anchor: string, view: "week" | "month", today: string) {
  const day = (d: string, outside = false): PlannerDay => ({ date: d, weekday: DAY_FMT(d, { weekday: "short" }), day: DAY_FMT(d, { day: "numeric", month: "short" }), today: d === today, outside });
  if (view === "week") {
    const w = weekOf(anchor);
    const title = `${DAY_FMT(w.start, { day: "numeric", month: "short" })} to ${DAY_FMT(w.end, { day: "numeric", month: "short", year: "numeric" })}`;
    return { from: w.start, to: w.end, days: w.days.map((d) => day(d)), title, prev: addLocalDays(w.start, -7), next: addLocalDays(w.start, 7) };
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
