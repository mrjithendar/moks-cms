import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { absoluteUrl } from "@/config/site";
import { addLocalDays } from "../editorial/zoned";
import { calendarZone } from "./ics";
import type { Actor } from "../posts";
import { createItemWithMeta, istToday } from "../seo-intel/calendar";
import { holdScheduledPost, unscheduleItem } from "../seo-intel/calendar-schedule";
import { activeConnection, providerOf, recordSync, type Connection, type ProviderDeps } from "./store";
import { CalendarProviderError, PROVIDER_LABELS, type CalendarEvent, type CalendarProvider, type EventInput, type EventWhen } from "./types";

/**
 * Two-way sync between the editorial items and the active connected calendar (D-186).
 *
 * Push: every dated item (not deleted) is one event; a new date, time or title updates it, and an item that loses its
 * date or is deleted loses its event. A Git article recorded after it was published (D-373, `brief.git_recorded` =
 * published_push) is the site's history, not a plan: it adds no event. Pull: when someone moves an item's event in
 * their calendar, the item takes the new date; when they delete the event, the item's date is cleared. Pull never publishes: a post that was scheduled
 * goes back to draft with a note, and a person presses Schedule again (AGENTS.md rule 10, D-148, D-181). An event
 * that moks-cms did not write becomes an item only when the admin turned that on for the connection.
 *
 * Links (calendar_event_link) remember what was last written, so each side's change is told apart from the other's.
 * A link is claimed before its event is created ("pending:…"), so two replicas never create the same event twice.
 */

/** How far around today the pull looks for moved or new events. */
export const PULL_BACK_DAYS = 30;
export const PULL_AHEAD_DAYS = 365;
/** The worker syncs the active calendar this often (all replicas; one claims each round). */
export const SYNC_EVERY_MINUTES = 5;
const PENDING_STALE_MINUTES = 10;

type ItemRow = { id: string; title: string; status: string; date: string | null; time: string | null; post_status: string | null };
type LinkRow = { item_id: string; external_id: string; synced_date: string | null; synced_time: string | null; synced_title: string | null; stale_pending: boolean };

export type SyncSummary = { created: number; updated: number; deleted: number; movedHere: number; clearedHere: number; newItems: number; skipped: number; errors: string[] };
const emptySummary = (): SyncSummary => ({ created: 0, updated: 0, deleted: 0, movedHere: 0, clearedHere: 0, newItems: 0, skipped: 0, errors: [] });

/**
 * The day and time an item is on: the date its post is scheduled or was published, else its planned date (the same
 * rule the calendar list uses), in the editorial time zone.
 */
async function itemRows(db: Db, itemId?: string): Promise<ItemRow[]> {
  const scope = itemId ? sql`and c.id = ${itemId}` : sql``;
  return rowsOf<ItemRow>(
    await db.execute(sql`
      select c.id, c.title, c.status, p.status as post_status,
        case when p.status = 'scheduled' and p.published_at is not null then to_char(p.published_at at time zone ${zoneName()}, 'YYYY-MM-DD')
             when c.status = 'published' and c.published_at is not null then to_char(c.published_at at time zone ${zoneName()}, 'YYYY-MM-DD')
             else c.target_date::text end as date,
        case when p.status = 'scheduled' and p.published_at is not null then to_char(p.published_at at time zone ${zoneName()}, 'HH24:MI')
             else to_char(c.target_time, 'HH24:MI') end as time
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      where c.status <> 'dropped' and coalesce(c.brief ->> 'git_recorded', '') <> 'published_push' ${scope}`),
  );
}

const zoneName = () => calendarZone();

const sameWhen = (a: EventWhen, date: string | null, time: string | null) => a.date === date && (a.time ?? null) === (time ?? null);

export function eventInputOf(item: { id: string; title: string; date: string; time: string | null; status: string }): EventInput {
  const link = absoluteUrl(`/admin/calendar?q=${encodeURIComponent(item.title.slice(0, 80))}`);
  const state = item.status === "published" ? "Published" : "Planned";
  return { itemId: item.id, title: item.title, description: `${state} on the editorial calendar. Open it in the CMS: ${link}`, when: { date: item.date, time: item.time } };
}

async function links(db: Db, connectionId: string, itemId?: string): Promise<LinkRow[]> {
  const scope = itemId ? sql`and item_id = ${itemId}` : sql``;
  return rowsOf<LinkRow>(
    await db.execute(sql`
      select item_id, external_id, synced_date::text as synced_date, to_char(synced_time, 'HH24:MI') as synced_time, synced_title,
        (external_id like 'pending:%' and synced_at < now() - make_interval(mins => ${PENDING_STALE_MINUTES})) as stale_pending
      from calendar_event_link where connection_id = ${connectionId} ${scope}`),
  );
}

async function saveLink(db: Db, connectionId: string, itemId: string, ev: CalendarEvent, title: string) {
  await db.execute(sql`
    insert into calendar_event_link (connection_id, item_id, external_id, etag, synced_date, synced_time, synced_title, synced_at)
    values (${connectionId}, ${itemId}, ${ev.id}, ${ev.etag}, ${ev.when.date}::date, ${ev.when.time}::time, ${title}, now())
    on conflict (connection_id, item_id) do update set external_id = excluded.external_id, etag = excluded.etag, synced_date = excluded.synced_date,
      synced_time = excluded.synced_time, synced_title = excluded.synced_title, synced_at = now()`);
}

/** Push one item to the calendar. Returns what happened, for the summary. */
async function pushOne(db: Db, conn: Connection, provider: CalendarProvider, item: ItemRow | undefined, link: LinkRow | undefined, itemId: string): Promise<"created" | "updated" | "deleted" | "skipped"> {
  const cal = conn.calendarId!;
  const dated = item && item.date;
  if (!dated) {
    if (!link) return "skipped";
    if (!link.external_id.startsWith("pending:")) await provider.deleteEvent(cal, link.external_id);
    await db.execute(sql`delete from calendar_event_link where connection_id = ${conn.id} and item_id = ${itemId}`);
    return "deleted";
  }
  const input = eventInputOf({ id: item.id, title: item.title, date: item.date!, time: item.time, status: item.status });
  if (link && !link.external_id.startsWith("pending:")) {
    if (sameWhen(input.when, link.synced_date, link.synced_time) && link.synced_title === item.title) return "skipped";
    const ev = await provider.putEvent(cal, input, link.external_id);
    await saveLink(db, conn.id, item.id, ev, item.title);
    return "updated";
  }
  if (link && !link.stale_pending) return "skipped"; // another replica is creating it
  if (link) await db.execute(sql`delete from calendar_event_link where connection_id = ${conn.id} and item_id = ${item.id} and external_id = ${link.external_id}`);
  const claim = `pending:${randomUUID()}`;
  const claimed = rowsOf<{ item_id: string }>(
    await db.execute(sql`insert into calendar_event_link (connection_id, item_id, external_id) values (${conn.id}, ${item.id}, ${claim}) on conflict do nothing returning item_id`),
  );
  if (!claimed.length) return "skipped";
  try {
    const ev = await provider.putEvent(cal, input, null);
    await saveLink(db, conn.id, item.id, ev, item.title);
    return "created";
  } catch (e) {
    await db.execute(sql`delete from calendar_event_link where connection_id = ${conn.id} and item_id = ${item.id} and external_id = ${claim}`);
    throw e;
  }
}

async function syncActor(db: Db, conn: Connection): Promise<Actor> {
  const { automationActor } = await import("../editorial/pipeline");
  const a = await automationActor(db, [conn.createdBy]);
  return { ...a, label: `Calendar sync (${PROVIDER_LABELS[conn.provider]})` };
}

/** The calendar moved an item's event: the item takes the new day and time. Never publishes. */
async function moveHere(db: Db, conn: Connection, item: ItemRow, when: EventWhen) {
  const actor = await syncActor(db, conn);
  if (item.post_status === "scheduled") {
    await holdScheduledPost(item.id, actor, `The date was moved to ${when.date}${when.time ? ` ${when.time}` : ""} in ${conn.calendarName ?? PROVIDER_LABELS[conn.provider]}. The post went back to draft: press Schedule to publish it at the new time.`);
  }
  // A date someone picks in their calendar is theirs, as on the calendar page (D-148): the automation won't re-plan it.
  await db.execute(sql`update seo_editorial_calendar set target_date = ${when.date}::date, target_time = ${when.time}::time, schedule_origin = 'person', updated_at = now() where id = ${item.id}`);
  await db.execute(sql`
    insert into seo_calendar_events (calendar_id, state, note, actor, detail)
    select id, pipeline_state, ${`Date moved in ${conn.calendarName ?? PROVIDER_LABELS[conn.provider]}.`}, ${actor.label}, ${JSON.stringify({ calendarSync: true, from: item.date, to: when.date, time: when.time })}::jsonb
    from seo_editorial_calendar where id = ${item.id}`);
}

/** Pull: apply changes made in the calendar since the last sync. Runs before push, so they are not overwritten. */
async function pull(db: Db, conn: Connection, provider: CalendarProvider, summary: SyncSummary) {
  const today = istToday();
  const from = addLocalDays(today, -PULL_BACK_DAYS);
  const to = addLocalDays(today, PULL_AHEAD_DAYS);
  const events = await provider.listEvents(conn.calendarId!, from, to);
  const byId = new Map(events.map((e) => [e.id, e]));
  const items = new Map((await itemRows(db)).map((i) => [i.id, i]));
  const known = await links(db, conn.id);
  const linkedIds = new Set(known.map((l) => l.external_id));
  const linkedItems = new Set(known.map((l) => l.item_id));

  for (const l of known) {
    if (l.external_id.startsWith("pending:")) continue;
    const item = items.get(l.item_id);
    if (!item || item.status === "published") continue;
    // The item changed here since the last sync: the push below writes it; the CMS wins a conflict.
    if (!(item.date === l.synced_date && (item.time ?? null) === (l.synced_time ?? null))) continue;
    try {
      let ev: CalendarEvent | null | undefined = byId.get(l.external_id);
      if (!ev) {
        if (l.synced_date && (l.synced_date < from || l.synced_date > to)) continue; // outside the window we read
        ev = await provider.getEvent(conn.calendarId!, l.external_id);
      }
      if (!ev) {
        // Deleted in the calendar: clear the item's date, as Unschedule would (a scheduled post goes back to draft).
        await unscheduleItem(item.id, await syncActor(db, conn));
        await db.execute(sql`delete from calendar_event_link where connection_id = ${conn.id} and item_id = ${item.id}`);
        summary.clearedHere++;
        continue;
      }
      if (sameWhen(ev.when, l.synced_date, l.synced_time)) continue;
      await moveHere(db, conn, item, ev.when);
      await saveLink(db, conn.id, item.id, ev, item.title);
      summary.movedHere++;
    } catch (e) {
      summary.errors.push(`${item.title}: ${(e as Error).message}`.slice(0, 200));
    }
  }

  for (const ev of events) {
    if (linkedIds.has(ev.id)) continue;
    // An event moks-cms wrote whose link was lost (for example after the calendar was picked again): link it back.
    if (ev.itemId && items.has(ev.itemId) && !linkedItems.has(ev.itemId)) {
      const item = items.get(ev.itemId)!;
      await saveLink(db, conn.id, item.id, { ...ev, when: { date: item.date ?? ev.when.date, time: item.date ? item.time : ev.when.time } }, item.title);
      linkedItems.add(item.id);
      continue;
    }
    if (ev.itemId || !conn.createItems || ev.when.date < today || !ev.title.trim()) continue;
    const title = ev.title.trim().slice(0, 200).padEnd(5, ".");
    const id = await createItemWithMeta(
      { title, targetDate: ev.when.date, targetTime: ev.when.time ?? undefined, notes: ev.description.slice(0, 2000) || undefined },
      { source: "manual", actor: `Calendar sync (${PROVIDER_LABELS[conn.provider]})`, fingerprint: `calendar:${conn.id}:${ev.id}`.slice(0, 200) },
      db,
    );
    if (!id) continue;
    await db.execute(sql`update seo_editorial_calendar set schedule_origin = 'person' where id = ${id}`);
    await saveLink(db, conn.id, id, ev, title);
    linkedItems.add(id);
    summary.newItems++;
  }
}

/** Push every item (or one) to the calendar. */
async function push(db: Db, conn: Connection, provider: CalendarProvider, summary: SyncSummary, itemId?: string) {
  const items = new Map((await itemRows(db, itemId)).map((i) => [i.id, i]));
  const known = new Map((await links(db, conn.id, itemId)).map((l) => [l.item_id, l]));
  const ids = itemId ? [itemId] : [...new Set([...items.keys(), ...known.keys()])];
  for (const id of ids) {
    const item = items.get(id);
    try {
      const r = await pushOne(db, conn, provider, item, known.get(id), id);
      if (r === "skipped") summary.skipped++;
      else summary[r]++;
    } catch (e) {
      summary.errors.push(`${item?.title ?? id}: ${(e as Error).message}`.slice(0, 200));
      if (e instanceof CalendarProviderError && e.code === "auth") break;
    }
  }
}

/** A full two-way sync of the active calendar. */
export async function syncNow(deps: ProviderDeps = {}, db?: Db): Promise<{ connection: Connection | null; summary: SyncSummary }> {
  const d = db ?? (await getDb());
  const active = await activeConnection(d);
  const summary = emptySummary();
  if (!active) return { connection: null, summary };
  try {
    const { connection, provider } = await providerOf(active.id, deps, d);
    await pull(d, connection, provider, summary);
    await push(d, connection, provider, summary);
  } catch (e) {
    summary.errors.unshift((e as Error).message.slice(0, 300));
  }
  const { errors, ...counts } = summary;
  await recordSync(active.id, { error: errors[0] ?? null, summary: { ...counts, errors: errors.slice(0, 20) } }, d);
  return { connection: active, summary };
}

/**
 * After an item changes in the CMS (created, dated, moved, renamed, unscheduled, deleted): write it to the active
 * calendar now. Best effort: a failure is recorded on the connection and the worker's next sync tries again.
 */
export async function pushItem(itemId: string, deps: ProviderDeps = {}, db?: Db): Promise<SyncSummary> {
  const d = db ?? (await getDb());
  const summary = emptySummary();
  const active = await activeConnection(d);
  if (!active) return summary;
  try {
    const { connection, provider } = await providerOf(active.id, deps, d);
    await push(d, connection, provider, summary, itemId);
  } catch (e) {
    summary.errors.push((e as Error).message.slice(0, 300));
  }
  if (summary.errors.length) await d.execute(sql`update calendar_connection set last_sync_error = ${summary.errors[0]!} where id = ${active.id}`);
  return summary;
}

/** Fire-and-forget form for API routes: the response does not wait for the calendar. */
export function pushItemSoon(itemId: string) {
  void pushItem(itemId).catch((e) => console.error("calendar push failed", (e as Error).message));
}

/**
 * The worker's round (lib/scheduler.ts, every 30 s on every replica): the active calendar is synced once every
 * SYNC_EVERY_MINUTES. The conditional update claims the round, so only one replica syncs it.
 */
export async function calendarSyncTick(deps: ProviderDeps = {}, db?: Db): Promise<SyncSummary | null> {
  const d = db ?? (await getDb());
  const claimed = rowsOf<{ id: string }>(
    await d.execute(sql`
      update calendar_connection set last_sync_at = now()
      where active and calendar_id is not null and (last_sync_at is null or last_sync_at < now() - make_interval(mins => ${SYNC_EVERY_MINUTES}))
      returning id`),
  );
  if (!claimed.length) return null;
  return (await syncNow(deps, d)).summary;
}
