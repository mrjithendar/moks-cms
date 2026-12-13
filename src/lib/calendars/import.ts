import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { addLocalDays } from "../editorial/zoned";
import { createItemWithMeta, istToday } from "../seo-intel/calendar";
import { isDay } from "../seo-intel/sqlutil";
import { icsFeedProvider } from "./providers/ics-feed";
import { ConnectionError, providerOf, setActive, type ProviderDeps } from "./store";
import { eventInputOf } from "./sync";
import type { CalendarEvent, CalendarProvider } from "./types";

/**
 * Import (D-186): copy the editorial calendar from a source to a destination calendar, for example when switching from
 * Google Calendar to Microsoft 365. Sources: the editorial items themselves, any connected calendar, or an .ics link.
 * The destination is a connected calendar moks-cms can write to.
 *
 * The CMS items stay the record: an event the CMS wrote (it carries the item's id) is written to the destination with
 * the item's current title, date and time, and linked, so switching the active calendar afterwards updates those
 * events instead of making new ones. Running the import twice changes nothing the second time. Events the CMS did not
 * write are skipped, or become new editorial items when the admin asks for that. Nothing is deleted from the source.
 * A preview (dry run) shows the plan and writes nothing.
 */
export const importSchema = z.object({
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("editorial") }),
    z.object({ kind: z.literal("connection"), id: z.string().uuid() }),
    z.object({ kind: z.literal("ics"), url: z.string().trim().min(8).max(2000) }),
  ]),
  destinationId: z.string().uuid(),
  from: z.string().refine(isDay, "Use YYYY-MM-DD").optional(),
  to: z.string().refine(isDay, "Use YYYY-MM-DD").optional(),
  /** Events the CMS did not write become new editorial items (otherwise they are skipped). */
  addOtherEvents: z.boolean().default(false),
  /** After a real run: make the destination the calendar the editorial dates live in. */
  activate: z.boolean().default(false),
  dryRun: z.boolean().default(true),
});
export type ImportInput = z.output<typeof importSchema>;

export type PlanRow = { title: string; date: string; time: string | null; action: "create" | "update" | "unchanged" | "new_item" | "skip"; note?: string };
export type ImportResult = { id: string; dryRun: boolean; counts: Record<PlanRow["action"], number> & { errors: number }; rows: PlanRow[]; errors: string[]; activated: boolean };

type Item = { id: string; title: string; status: string; date: string | null; time: string | null };

async function items(db: Db): Promise<Map<string, Item>> {
  const { calendarZone } = await import("./ics");
  const tz = calendarZone();
  const r = rowsOf<Item>(
    await db.execute(sql`
      select c.id, c.title, c.status,
        case when p.status = 'scheduled' and p.published_at is not null then to_char(p.published_at at time zone ${tz}, 'YYYY-MM-DD')
             when c.status = 'published' and c.published_at is not null then to_char(c.published_at at time zone ${tz}, 'YYYY-MM-DD')
             else c.target_date::text end as date,
        case when p.status = 'scheduled' and p.published_at is not null then to_char(p.published_at at time zone ${tz}, 'HH24:MI')
             else to_char(c.target_time, 'HH24:MI') end as time
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      where c.status <> 'dropped'`),
  );
  return new Map(r.map((i) => [i.id, i]));
}

export async function runImport(input: ImportInput, createdBy: string | null, deps: ProviderDeps = {}, db?: Db): Promise<ImportResult> {
  const d = db ?? (await getDb());
  const today = istToday();
  const from = input.from ?? addLocalDays(today, -30);
  const to = input.to ?? addLocalDays(today, 365);
  if (from > to) throw new ConnectionError("The start of the range is after its end.");

  const { connection: dest, provider: destProvider } = await providerOf(input.destinationId, deps, d);
  if (!dest.writable) throw new ConnectionError("The destination must be a calendar the CMS can write to (Google, Microsoft 365 or CalDAV), not an .ics feed.");
  if (!dest.calendarId) throw new ConnectionError("Pick which calendar the destination uses first.");
  if (input.source.kind === "connection" && input.source.id === dest.id) throw new ConnectionError("Pick a source other than the destination.");

  const all = await items(d);
  // What the source holds, as (item id or null, event) pairs; the editorial source is the items themselves.
  let sourceEvents: { itemId: string | null; ev: CalendarEvent | null; item: Item | null }[];
  if (input.source.kind === "editorial") {
    sourceEvents = [...all.values()].filter((i) => i.date && i.date >= from && i.date <= to).map((i) => ({ itemId: i.id, ev: null, item: i }));
  } else {
    let src: CalendarProvider;
    let calId: string;
    if (input.source.kind === "ics") {
      src = icsFeedProvider(input.source.url, "iCal feed", deps.icsRequest);
      calId = input.source.url;
    } else {
      const s = await providerOf(input.source.id, deps, d);
      if (!s.connection.calendarId) throw new ConnectionError("Pick which calendar the source uses first.");
      src = s.provider;
      calId = s.connection.calendarId;
    }
    const evs = await src.listEvents(calId, from, to);
    sourceEvents = evs.map((ev) => ({ itemId: ev.itemId && all.has(ev.itemId) ? ev.itemId : null, ev, item: ev.itemId ? (all.get(ev.itemId) ?? null) : null }));
  }

  const existing = await destProvider.listEvents(dest.calendarId, addLocalDays(from, -1), addLocalDays(to, 1));
  const destByItem = new Map(existing.filter((e) => e.itemId).map((e) => [e.itemId!, e]));
  const rows: PlanRow[] = [];
  const errors: string[] = [];
  const done = new Set<string>();

  for (const { itemId, ev, item } of sourceEvents) {
    if (itemId && item) {
      if (done.has(itemId)) continue;
      done.add(itemId);
      if (!item.date) {
        rows.push({ title: item.title, date: ev?.when.date ?? "", time: ev?.when.time ?? null, action: "skip", note: "This item has no date in the CMS any more." });
        continue;
      }
      const inputEv = eventInputOf({ id: item.id, title: item.title, date: item.date, time: item.time, status: item.status });
      const there = destByItem.get(item.id);
      const note = ev && (ev.when.date !== item.date || (ev.when.time ?? null) !== (item.time ?? null)) ? `The source has it on ${ev.when.date}${ev.when.time ? ` ${ev.when.time}` : ""}; the CMS date is used.` : undefined;
      const unchanged = there && there.title === item.title && there.when.date === item.date && (there.when.time ?? null) === (item.time ?? null);
      const action: PlanRow["action"] = unchanged ? "unchanged" : there ? "update" : "create";
      rows.push({ title: item.title, date: item.date, time: item.time, action, ...(note ? { note } : {}) });
      if (input.dryRun) continue;
      try {
        const written = unchanged ? there! : await destProvider.putEvent(dest.calendarId, inputEv, there?.id ?? null);
        await d.execute(sql`
          insert into calendar_event_link (connection_id, item_id, external_id, etag, synced_date, synced_time, synced_title)
          values (${dest.id}, ${item.id}, ${written.id}, ${written.etag}, ${item.date}::date, ${item.time}::time, ${item.title})
          on conflict (connection_id, item_id) do update set external_id = excluded.external_id, etag = excluded.etag, synced_date = excluded.synced_date,
            synced_time = excluded.synced_time, synced_title = excluded.synced_title, synced_at = now()`);
      } catch (e) {
        errors.push(`${item.title}: ${(e as Error).message}`.slice(0, 200));
      }
      continue;
    }
    if (!ev) continue;
    if (!input.addOtherEvents || !ev.title.trim()) {
      rows.push({ title: ev.title || "(no title)", date: ev.when.date, time: ev.when.time, action: "skip", note: ev.itemId ? "Its editorial item was deleted." : "Not written by the CMS." });
      continue;
    }
    rows.push({ title: ev.title, date: ev.when.date, time: ev.when.time, action: "new_item" });
    if (input.dryRun) continue;
    try {
      const title = ev.title.trim().slice(0, 200).padEnd(5, ".");
      const id = await createItemWithMeta(
        { title, targetDate: ev.when.date, targetTime: ev.when.time ?? undefined, notes: ev.description.slice(0, 2000) || undefined },
        { source: "manual", actor: "Calendar import", fingerprint: `import:${ev.id}`.slice(0, 200) },
        d,
      );
      if (!id) continue; // imported before
      await d.execute(sql`update seo_editorial_calendar set schedule_origin = 'person' where id = ${id}`);
      const written = await destProvider.putEvent(dest.calendarId, eventInputOf({ id, title, date: ev.when.date, time: ev.when.time, status: "approved" }), null);
      await d.execute(sql`
        insert into calendar_event_link (connection_id, item_id, external_id, etag, synced_date, synced_time, synced_title)
        values (${dest.id}, ${id}, ${written.id}, ${written.etag}, ${ev.when.date}::date, ${ev.when.time}::time, ${title})
        on conflict (connection_id, item_id) do nothing`);
    } catch (e) {
      errors.push(`${ev.title}: ${(e as Error).message}`.slice(0, 200));
    }
  }

  let activated = false;
  if (!input.dryRun && input.activate && !errors.length) {
    await setActive(dest.id, d);
    activated = true;
  }
  const counts = { create: 0, update: 0, unchanged: 0, new_item: 0, skip: 0, errors: errors.length };
  for (const r of rows) counts[r.action]++;
  const sourceRecord = input.source.kind === "ics" ? { kind: "ics", host: new URL(input.source.url.replace(/^webcals?:/i, "https:")).host } : input.source;
  const [rec] = rowsOf<{ id: string }>(
    await d.execute(sql`
      insert into calendar_import (source, destination_id, range_from, range_to, dry_run, counts, errors, created_by)
      values (${JSON.stringify(sourceRecord)}::jsonb, ${dest.id}, ${from}::date, ${to}::date, ${input.dryRun}, ${JSON.stringify({ ...counts, activated })}::jsonb, ${JSON.stringify(errors.slice(0, 50))}::jsonb, ${createdBy})
      returning id`),
  );
  rows.sort((a, b) => (a.date + (a.time ?? "")).localeCompare(b.date + (b.time ?? "")));
  return { id: rec!.id, dryRun: input.dryRun, counts, rows: rows.slice(0, 200), errors, activated };
}

export async function recentImports(limit = 10, db?: Db) {
  const d = db ?? (await getDb());
  return rowsOf<{ id: string; source: Record<string, unknown>; destination_id: string | null; range_from: string; range_to: string; dry_run: boolean; counts: Record<string, number>; created_by: string | null; created_at: string }>(
    await d.execute(sql`select id, source, destination_id, range_from::text, range_to::text, dry_run, counts, created_by, created_at from calendar_import where not dry_run order by created_at desc limit ${limit}`),
  );
}
