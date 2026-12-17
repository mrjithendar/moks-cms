import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "../posts";
import { CalendarError } from "../seo-intel/calendar";
import { isDay } from "../seo-intel/sqlutil";
import { editorialTimeZone, slotRules } from "./pipeline";
import { getEditorialSettings } from "./settings";
import { conflictAt } from "./slots";
import { addLocalDays, zonedParts, zonedToUtc } from "./zoned";

/**
 * Calendar → weekly planner: dragging an item to another day (D-305). It changes the item's planned date and nothing
 * else: it never schedules, publishes or starts a draft, unlike Schedule (calendar-schedule.ts), which is a person's
 * approval of the draft. So:
 *
 * - an item whose post is scheduled or live is refused (Reschedule, in the row's details, moves those, with its checks);
 * - a day before today is refused;
 * - the day must fit the publishing limits (Editorial Settings: per day, per week, minimum gap), counted against the
 *   other dated items and the scheduled and published posts, as the automation counts them;
 * - the item keeps its time of day; the date becomes a person's (schedule_origin "person"), so the automation does not
 *   plan it again by itself, as when they pick a date in a connected calendar (calendars/sync.ts moveHere).
 *
 * The check and the move are one transaction that holds the planner's slot lock (KAN-188 finding 12): two items dragged
 * to the same day at the same moment are checked one after the other, so the second one sees the first, and the move
 * only lands if the item is still where it was read.
 */
export type MoveResult = { id: string; date: string; time: string | null; from?: string | null };

const CONFLICT: Record<"day" | "week" | "gap", string> = {
  day: "That day already has as many publications as Editorial Settings allow.",
  week: "That week already has as many publications as Editorial Settings allow.",
  gap: "That time is too close to another publication for the minimum gap in Editorial Settings.",
};

/** One lock for every planner move, held until its transaction ends. */
const SLOT_LOCK = sql`select pg_advisory_xact_lock(hashtext('moks:editorial-planner-slots'))`;

export async function moveItemDate(id: string, date: string, actor: Actor, opts: { db?: Db; now?: Date } = {}): Promise<MoveResult> {
  if (!isDay(date)) throw new CalendarError("Use a date as YYYY-MM-DD.", 400);
  const settings = await getEditorialSettings(); // before the transaction: nothing inside it waits on a second connection
  const outer = opts.db ?? (await getDb());
  return outer.transaction(async (tx) => moveWithin(tx as unknown as Db, id, date, actor, settings, opts.now ?? new Date()));
}

async function moveWithin(db: Db, id: string, date: string, actor: Actor, settings: Awaited<ReturnType<typeof getEditorialSettings>>, now: Date): Promise<MoveResult> {
  const tz = editorialTimeZone();
  await db.execute(SLOT_LOCK);
  const [item] = rowsOf<{ id: string; status: string; trashed_at: string | null; pipeline_state: string | null; target_date: string | null; target_time: string | null; post_id: string | null; post_status: string | null }>(
    await db.execute(sql`
      select c.id, c.status, c.trashed_at, c.pipeline_state, c.target_date::text as target_date, to_char(c.target_time, 'HH24:MI') as target_time,
        c.post_id, p.status as post_status
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      where c.id = ${id}`),
  );
  if (!item || item.status === "dropped" || item.trashed_at) throw new CalendarError("Calendar item not found.", 404);
  if (item.status === "published" || item.pipeline_state === "published" || item.post_status === "published") throw new CalendarError("This item is already published.", 409);
  if (item.post_status === "scheduled") throw new CalendarError("This item's post is scheduled to publish. Open the item and use Reschedule to move it.", 409);
  if (item.pipeline_state === "cancelled") throw new CalendarError("This item was cancelled.", 409);
  if (date < zonedParts(now, tz).date) throw new CalendarError("Pick today or a later day.", 400);
  if (item.target_date === date) return { id, date, time: item.target_time };

  const rules = slotRules(settings, tz);
  const time = item.target_time ?? [...settings.times].sort()[0] ?? "09:00";
  const at = zonedToUtc(date, time, tz);
  const from = addLocalDays(date, -8);
  const to = addLocalDays(date, 8);
  // Taken: other dated items whose post is not out yet (by their planned time) and scheduled or live posts (by theirs).
  const taken = rowsOf<{ at: string }>(
    await db.execute(sql`
      select coalesce(case when p.status in ('scheduled', 'published') then p.published_at end,
        ((c.target_date::text || ' ' || coalesce(to_char(c.target_time, 'HH24:MI'), ${time}))::timestamp at time zone ${tz})) as at
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      where c.id <> ${id} and c.status <> 'dropped' and c.trashed_at is null and c.target_date between ${from}::date and ${to}::date
      union all
      select p.published_at from post p
      where p.deleted_at is null and p.status in ('scheduled', 'published') and p.published_at is not null
        and p.published_at >= ${zonedToUtc(from, "00:00", tz).toISOString()} and p.published_at < ${zonedToUtc(to, "23:59", tz).toISOString()}
        and not exists (select 1 from seo_editorial_calendar c where c.post_id = p.id and c.id <> ${id} and c.status <> 'dropped' and c.trashed_at is null)
        and (${item.post_id}::uuid is null or p.id <> ${item.post_id}::uuid)`),
  )
    .filter((r) => r.at)
    .map((r) => new Date(r.at));
  const conflict = conflictAt(at, taken, rules);
  if (conflict) throw new CalendarError(`${CONFLICT[conflict]} The date was not changed.`, 409);

  // Only if the item is still as it was read; the move and its history row commit together.
  const moved = rowsOf<{ calendar_id: string }>(
    await db.execute(sql`
      with moved as (
        update seo_editorial_calendar set target_date = ${date}::date, schedule_origin = 'person', updated_at = now()
        where id = ${id} and target_date is not distinct from ${item.target_date}::date and status <> 'dropped' and trashed_at is null
        returning id, pipeline_state)
      insert into seo_calendar_events (calendar_id, state, note, actor, detail)
      select id, pipeline_state, ${`Date moved to ${date} on the planner.`}, ${actor.label}, ${JSON.stringify({ planner: true, from: item.target_date, to: date })}::jsonb
      from moved returning calendar_id`),
  );
  if (!moved.length) throw new CalendarError("The item changed while it was being moved. Reload the planner and try again.", 409);
  return { id, date, time: item.target_time, from: item.target_date };
}
