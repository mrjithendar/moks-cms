import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { CalendarEvent, CalendarProvider, EventInput } from "@/lib/calendars/types";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const cal = await import("@/lib/seo-intel/calendar");
const { addLocalDays } = await import("@/lib/editorial/zoned");
const { syncNow } = await import("@/lib/calendars/sync");
const { runImport, importSchema } = await import("@/lib/calendars/import");
const store = await import("@/lib/calendars/store");

/** Two-way sync and import of the connected calendar (D-186), against an in-memory calendar. */

function memoryCalendar(kind: CalendarProvider["kind"] = "caldav") {
  const events = new Map<string, CalendarEvent>();
  let n = 0;
  const provider: CalendarProvider = {
    kind,
    async listCalendars() {
      return [{ id: "cal", name: "Editorial", primary: true, readOnly: false }];
    },
    async listEvents(_c, from, to) {
      return [...events.values()].filter((e) => e.when.date >= from && e.when.date <= to);
    },
    async getEvent(_c, id) {
      return events.get(id) ?? null;
    },
    async putEvent(_c, input: EventInput, id) {
      const eid = id && events.has(id) ? id : `ev${++n}`;
      const ev: CalendarEvent = { id: eid, title: input.title, description: input.description, when: input.when, itemId: input.itemId, etag: null, url: null };
      events.set(eid, ev);
      return ev;
    },
    async deleteEvent(_c, id) {
      events.delete(id);
    },
  };
  return { provider, events };
}

let db: Db;
const today = () => cal.istToday();

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
afterEach(() => setDbForTests(undefined));

async function connection(opts: { active?: boolean; createItems?: boolean; label?: string } = {}) {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into calendar_connection (provider, label, account, calendar_id, calendar_name, credentials, active, create_items, created_by)
      values ('caldav', ${opts.label ?? "Work"}, 'me@example.com', 'cal', 'Editorial', '{}'::jsonb, ${opts.active ?? true}, ${opts.createItems ?? false}, 'admin') returning id`),
  );
  return r!.id;
}

async function item(title: string, date?: string, time?: string) {
  return (await cal.createItemWithMeta({ title, targetDate: date, targetTime: time }, { source: "manual" }, db))!;
}

async function itemRow(id: string) {
  const [r] = rowsOf<{ target_date: string | null; target_time: string | null; schedule_origin: string | null }>(
    await db.execute(sql`select target_date::text, to_char(target_time, 'HH24:MI') as target_time, schedule_origin from seo_editorial_calendar where id = ${id}`),
  );
  return r!;
}

describe("two-way sync", () => {
  it("writes each dated item as one event, and does nothing the second time", async () => {
    const { provider, events } = memoryCalendar();
    await connection();
    const dated = await item("Helm chart testing in CI", addLocalDays(today(), 3), "10:00");
    await item("An undated idea about etcd");
    const first = await syncNow({ providerFor: () => provider }, db);
    expect(first.summary).toMatchObject({ created: 1, errors: [] });
    expect([...events.values()]).toEqual([expect.objectContaining({ itemId: dated, title: "Helm chart testing in CI", when: { date: addLocalDays(today(), 3), time: "10:00" } })]);
    expect([...events.values()][0]!.description).toContain("Planned on the editorial calendar");
    const second = await syncNow({ providerFor: () => provider }, db);
    expect(second.summary).toMatchObject({ created: 0, updated: 0, movedHere: 0 });
    expect(events.size).toBe(1);
  });

  it("takes a date moved in the calendar as a person's date, and clears the date of a deleted event", async () => {
    const { provider, events } = memoryCalendar();
    await connection();
    const a = await item("Argo rollouts canary steps", addLocalDays(today(), 2), "09:00");
    const b = await item("Kubernetes ingress compared", addLocalDays(today(), 4));
    await syncNow({ providerFor: () => provider }, db);
    const evA = [...events.values()].find((e) => e.itemId === a)!;
    const evB = [...events.values()].find((e) => e.itemId === b)!;
    evA.when = { date: addLocalDays(today(), 9), time: "15:30" };
    events.delete(evB.id);

    const r = await syncNow({ providerFor: () => provider }, db);
    expect(r.summary).toMatchObject({ movedHere: 1, clearedHere: 1, errors: [] });
    expect(await itemRow(a)).toEqual({ target_date: addLocalDays(today(), 9), target_time: "15:30", schedule_origin: "person" });
    expect((await itemRow(b)).target_date).toBeNull();
    const notes = rowsOf<{ note: string; actor: string }>(await db.execute(sql`select note, actor from seo_calendar_events where calendar_id = ${a} and note like 'Date moved%'`));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.note).toBe("Date moved in Editorial.");
    expect(notes[0]!.actor).toMatch(/^Calendar sync \(/);
    // The cleared item's link is gone, and no event comes back for it.
    expect([...events.values()].some((e) => e.itemId === b)).toBe(false);
  });

  it("lets the CMS win when the item changed here too", async () => {
    const { provider, events } = memoryCalendar();
    await connection();
    const a = await item("Terraform state locking", addLocalDays(today(), 2));
    await syncNow({ providerFor: () => provider }, db);
    const ev = [...events.values()][0]!;
    ev.when = { date: addLocalDays(today(), 20), time: null };
    await db.execute(sql`update seo_editorial_calendar set target_date = ${addLocalDays(today(), 5)}::date where id = ${a}`);
    await syncNow({ providerFor: () => provider }, db);
    expect((await itemRow(a)).target_date).toBe(addLocalDays(today(), 5));
    expect(events.get(ev.id)!.when.date).toBe(addLocalDays(today(), 5));
  });

  it("turns a new event into an item only when the connection asks for it, and only once", async () => {
    const { provider, events } = memoryCalendar();
    const conn = await connection();
    events.set("x1", { id: "x1", title: "Write about Cilium", description: "From the calendar", when: { date: addLocalDays(today(), 6), time: "11:00" }, itemId: null, etag: null, url: null });
    expect((await syncNow({ providerFor: () => provider }, db)).summary.newItems).toBe(0);
    await store.updateConnection(conn, { createItems: true }, db);
    expect((await syncNow({ providerFor: () => provider }, db)).summary.newItems).toBe(1);
    expect((await syncNow({ providerFor: () => provider }, db)).summary.newItems).toBe(0);
    const made = rowsOf<{ title: string; target_date: string; schedule_origin: string }>(await db.execute(sql`select title, target_date::text, schedule_origin from seo_editorial_calendar where title = 'Write about Cilium'`));
    expect(made).toEqual([{ title: "Write about Cilium", target_date: addLocalDays(today(), 6), schedule_origin: "person" }]);
    expect(events.size).toBe(1); // linked to the event it came from, not written again
  });

  it("does nothing without an active calendar, and records the last sync on the connection", async () => {
    const { provider } = memoryCalendar();
    expect((await syncNow({ providerFor: () => provider }, db)).connection).toBeNull();
    await connection();
    await syncNow({ providerFor: () => { throw new Error("The calendar is down"); } }, db);
    expect((await store.activeConnection(db))!.lastSyncError).toBe("The calendar is down");
  });
});

describe("choosing the active calendar", () => {
  it("keeps one active connection and refuses an .ics feed", async () => {
    const a = await connection({ label: "A" });
    const b = await connection({ active: false, label: "B" });
    await store.setActive(b, db);
    expect((await store.activeConnection(db))!.id).toBe(b);
    expect((await store.getConnection(a, db))!.active).toBe(false);
    const [feed] = rowsOf<{ id: string }>(await db.execute(sql`insert into calendar_connection (provider, label, calendar_id, calendar_url, credentials) values ('ics', 'Feed', 'https://example.com/a.ics', 'https://example.com/a.ics', '{}'::jsonb) returning id`));
    await expect(store.setActive(feed!.id, db)).rejects.toThrow();
    await store.setActive(null, db);
    expect(await store.activeConnection(db)).toBeNull();
  });
});

describe("import from a source to a destination", () => {
  it("previews without writing, then writes the CMS items once and can make the destination active", async () => {
    const dest = memoryCalendar();
    const destId = await connection({ active: false, label: "New" });
    const a = await item("Gateway API migration guide", addLocalDays(today(), 3), "08:00");
    const deps = { providerFor: () => dest.provider };

    const preview = await runImport(importSchema.parse({ source: { kind: "editorial" }, destinationId: destId }), "admin", deps, db);
    expect(preview).toMatchObject({ dryRun: true, counts: { create: 1, errors: 0 }, activated: false });
    expect(dest.events.size).toBe(0);

    const real = await runImport(importSchema.parse({ source: { kind: "editorial" }, destinationId: destId, dryRun: false, activate: true }), "admin", deps, db);
    expect(real).toMatchObject({ dryRun: false, counts: { create: 1 }, activated: true });
    expect([...dest.events.values()]).toEqual([expect.objectContaining({ itemId: a, when: { date: addLocalDays(today(), 3), time: "08:00" } })]);
    expect((await store.activeConnection(db))!.id).toBe(destId);

    const again = await runImport(importSchema.parse({ source: { kind: "editorial" }, destinationId: destId, dryRun: false }), "admin", deps, db);
    expect(again.counts).toMatchObject({ create: 0, unchanged: 1 });
    expect(dest.events.size).toBe(1);
    // The link written by the import keeps the next sync from creating a second event.
    expect((await syncNow(deps, db)).summary.created).toBe(0);
  });

  it("moves events from one connected calendar to another, keeps CMS dates, and adds other events only when asked", async () => {
    const old = memoryCalendar();
    const neu = memoryCalendar();
    const oldId = await connection({ label: "Old" });
    const newId = await connection({ active: false, label: "New" });
    const a = await item("Service mesh costs", addLocalDays(today(), 5));
    await syncNow({ providerFor: () => old.provider }, db);
    old.events.set("other", { id: "other", title: "Team offsite", description: "", when: { date: addLocalDays(today(), 7), time: null }, itemId: null, etag: null, url: null });
    const deps = { providerFor: (c: { id: string }) => (c.id === oldId ? old.provider : neu.provider) };

    const skip = await runImport(importSchema.parse({ source: { kind: "connection", id: oldId }, destinationId: newId, dryRun: false }), "admin", deps, db);
    expect(skip.counts).toMatchObject({ create: 1, skip: 1, new_item: 0 });
    expect([...neu.events.values()].map((e) => e.itemId)).toEqual([a]);

    const add = await runImport(importSchema.parse({ source: { kind: "connection", id: oldId }, destinationId: newId, dryRun: false, addOtherEvents: true }), "admin", deps, db);
    expect(add.counts).toMatchObject({ unchanged: 1, new_item: 1 });
    expect(neu.events.size).toBe(2);
    await expect(runImport(importSchema.parse({ source: { kind: "connection", id: newId }, destinationId: newId }), "admin", deps, db)).rejects.toThrow(/other than the destination/);
    // Nothing was removed from the source.
    expect(old.events.size).toBe(2);
  });
});
