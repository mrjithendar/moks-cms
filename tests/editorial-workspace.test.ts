import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const kickoff = vi.fn();
vi.mock("@/lib/seo-agent/client", async (orig) => ({ ...(await orig<typeof import("@/lib/seo-agent/client")>()), kickoff: (...a: unknown[]) => kickoff(...a) }));

const ws = await import("@/lib/editorial/workspace");
const life = await import("@/lib/editorial/topic-lifecycle");
const move = await import("@/lib/editorial/move-date");
const settings = await import("@/lib/editorial/settings");

/**
 * D-305 (redesign Phase 3): the unified Calendar read model. One record per piece of content, the same stage as
 * Topics, every filter and the paging in SQL, one query per page.
 */

let db: Db;
let n = 0;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  n = 0;
});
afterEach(() => setDbForTests(undefined));

async function topic(title: string, cols: { status?: string; validation?: string; calendarId?: string | null; category?: string; kind?: string; score?: number; seen?: string } = {}) {
  n += 1;
  const sources = JSON.stringify([{ kind: cols.kind ?? "news", ref: `r${n}` }]);
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation_status, calendar_id, category, sources, score, last_seen_at)
      values (${`fp-${n}`}, ${title}, ${cols.status ?? "new"}, ${cols.validation ?? "new"}, ${cols.calendarId ?? null}, ${cols.category ?? null}, ${sources}::jsonb, ${cols.score ?? null},
        ${cols.seen ?? new Date().toISOString()}::timestamptz) returning id`),
  );
  return r!.id;
}

async function item(title: string, cols: { state?: string; status?: string; date?: string | null; trashed?: boolean; category?: string; owner?: string; brief?: Record<string, unknown> } = {}) {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, pipeline_state, target_date, trashed_at, category, owner_id, brief)
      values (${title}, ${cols.status ?? "approved"}, 'editorial_idea', ${cols.state ?? "calendar_created"}, ${cols.date ?? null}::date,
        ${cols.trashed ? new Date().toISOString() : null}::timestamptz, ${cols.category ?? null}, ${cols.owner ?? null}, ${JSON.stringify(cols.brief ?? { source: "manual" })}::jsonb) returning id`),
  );
  return r!.id;
}

describe("unified read model", () => {
  it("gives each topic the stage Topics gives it (an undated item reads as no date yet)", async () => {
    const plain = { not_validated: "new", valid: "valid", invalid: "invalid", held: "held", failed: "failed" } as const;
    for (const [name, v] of Object.entries(plain)) await topic(`Topic ${name}`, { validation: v });
    await topic("Rejected one", { status: "rejected" });
    await topic("Routed one", { status: "routed" });
    await topic("Expired one", { status: "expired" });
    await topic("Archived one", { status: "archived" });
    await topic("Trashed one", { status: "trashed" });
    const dropped = await item("Dropped item", { status: "dropped" });
    await topic("Taken off the calendar", { status: "scheduled", calendarId: dropped });
    const states = ["calendar_created", "article_research", "research_failed", "ready_for_review", "validation_failed", "content_validated", "scheduled", "published", "cancelled"];
    for (const s of states) await topic(`On calendar ${s}`, { status: "scheduled", validation: "valid", calendarId: await item(`Item ${s}`, { state: s, date: "2030-01-10" }) });
    await topic("Undated", { status: "scheduled", validation: "valid", calendarId: await item("Undated item", { state: "calendar_created" }) });

    const { rows: topics } = await life.readTopics({}, db);
    const { rows } = await ws.queryWorkspace({ status: "all", pageSize: 500 }, db);
    const trash = await ws.queryWorkspace({ status: "trashed" }, db);
    const byTopic = new Map([...rows, ...trash.rows].map((r) => [r.topicId, r]));
    for (const t of topics) {
      const r = byTopic.get(t.id);
      expect(r, t.title).toBeDefined();
      const want = t.stage === "planned" && !t.calendar?.targetDate ? "unscheduled" : t.stage;
      expect(`${t.title}: ${r!.stage}`).toBe(`${t.title}: ${want}`);
    }
  });

  it("shows a calendar item linked from two topics once, and an item with no topic too", async () => {
    const c = await item("Shared item", { date: "2030-02-01" });
    const old = await topic("Older duplicate", { status: "new", calendarId: c, seen: "2020-01-01T00:00:00Z" });
    const main = await topic("Scheduled topic", { status: "scheduled", validation: "valid", calendarId: c });
    const lone = await item("Calendar only", { date: "2030-02-02" });
    const { rows } = await ws.queryWorkspace({ status: "all" }, db);
    expect(rows.filter((r) => r.calendarId === c)).toHaveLength(1);
    expect(rows.find((r) => r.calendarId === c)!.topicId).toBe(main);
    expect(rows.some((r) => r.topicId === old)).toBe(false);
    expect(rows.find((r) => r.calendarId === lone)).toMatchObject({ key: `c:${lone}`, topicId: null, source: "manual", stage: "planned", workflowStage: "scheduling" });
  });

  it("filters, sorts and pages in SQL with one query a page", async () => {
    for (let i = 0; i < 30; i++) await topic(`Kubernetes topic ${String(i).padStart(2, "0")}`, { validation: i % 3 ? "valid" : "new", category: i % 2 ? "kubernetes" : "devops", score: i });
    await item("Terraform plan", { date: "2030-03-04", category: "devops", owner: "admin" });
    const spy = vi.spyOn(db, "execute");
    const page = await ws.queryWorkspace({ status: "validated", category: "kubernetes", sort: "score", page: 2, pageSize: 5 }, db);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    // 30 topics, two in three valid, half kubernetes (odd i): odd i not divisible by 3 → 10.
    expect(page.total).toBe(10);
    expect(page.pages).toBe(2);
    expect(page.rows).toHaveLength(5);
    expect(page.rows.map((r) => r.score)).toEqual([...page.rows.map((r) => r.score)].sort((a, b) => b! - a!));
    expect((await ws.queryWorkspace({ q: "terraform" }, db)).rows.map((r) => r.title)).toEqual(["Terraform plan"]);
    expect((await ws.queryWorkspace({ q: "100%_" }, db)).total).toBe(0);
    expect((await ws.queryWorkspace({ author: "admin" }, db)).rows[0]).toMatchObject({ title: "Terraform plan", authorName: "Admin" });
    expect((await ws.queryWorkspace({ from: "2030-03-01", to: "2030-03-31" }, db)).total).toBe(1);
    expect((await ws.queryWorkspace({ validation: "none" }, db)).total).toBe(1);
    expect((await ws.queryWorkspace({ stage: "topic_ranking" }, db)).total).toBe(20);
  });

  it("counts every bucket under the other filters, and the default list shows only validated topics and calendar items (KAN-239)", async () => {
    await topic("New one");
    await topic("Valid one", { validation: "valid" });
    await topic("Invalid one", { validation: "invalid" });
    await topic("Held one", { validation: "held" });
    await topic("Errored one", { validation: "failed" });
    await item("Failed draft", { state: "generation_failed", date: "2030-01-01" });
    await item("In the trash", { trashed: true, status: "dropped" });
    const counts = await ws.workspaceCounts({}, db);
    expect(counts).toMatchObject({ new: 1, validated: 1, failed: 1, invalid: 3, closed: 0, trashed: 1, in_progress: 0 });
    expect((await ws.queryWorkspace({}, db)).rows.map((r) => r.title).sort()).toEqual(["Failed draft", "Valid one"]);
    // Invalid topics: what validation turned down, held or could not judge.
    expect((await ws.queryWorkspace({ status: "invalid" }, db)).rows.map((r) => r.title).sort()).toEqual(["Errored one", "Held one", "Invalid one"]);
    const spy = vi.spyOn(db, "execute");
    await ws.workspaceCounts({ q: "one" }, db);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("lets only an item whose post is not scheduled or live move on the planner", () => {
    expect(ws.canMoveDate({ stage: "planned", postStatus: null })).toBe(true);
    expect(ws.canMoveDate({ stage: "drafting", postStatus: "draft" })).toBe(true);
    expect(ws.canMoveDate({ stage: "approved", postStatus: "scheduled" })).toBe(false);
    expect(ws.canMoveDate({ stage: "published", postStatus: "published" })).toBe(false);
  });

  it("reads the address without failing on anything unknown", () => {
    const q = ws.parseWorkspaceQuery({ status: "bogus", sort: "x", size: "13", page: "-3", from: "2030-1-1", category: "Bad Cat", stage: "promotion", validation: "valid" });
    expect(q).toMatchObject({ status: "active", sort: "updated", pageSize: 25, page: 1, from: undefined, category: undefined, stage: undefined, validation: "valid" });
    expect(ws.parseKey("c:0b7c1a3e-4b8a-4d8e-9a7f-1c2d3e4f5a6b")).toEqual({ kind: "c", id: "0b7c1a3e-4b8a-4d8e-9a7f-1c2d3e4f5a6b" });
    expect(ws.parseKey("x:abc")).toBeNull();
    // Links from before the workspace keep landing on the same items (D-306).
    expect(ws.legacyWorkspaceParams({ phase: "unscheduled", source: "git" }, "2026-12-15")).toMatchObject({ status: "validated", source: "git" });
    expect(ws.legacyWorkspaceParams({ draft: "ready", phase: "" }, "2026-12-15").status).toBe("awaiting_review");
    expect(ws.legacyWorkspaceParams({ due: "past" }, "2026-12-15")).toMatchObject({ status: "scheduled", to: "2026-12-14" });
    expect(ws.legacyWorkspaceParams({ status: "failed", phase: "published" }, "2026-12-15").status).toBe("failed");
  });

  it("summarizes the workflow stages from runs and events, leaving stages with no record out", () => {
    const s = ws.summarizeStages(
      [
        { runId: "r1", flow: "draft_topic_flow", status: "failed", step: null, error: "boom", attempt: 1, maxAttempts: 2, startedAt: "2030-01-01T10:00:00.000Z", finishedAt: "2030-01-01T10:05:00.000Z" },
        { runId: "r2", flow: "validate_calendar_topic_flow", status: "succeeded", step: null, error: null, attempt: 1, maxAttempts: 1, startedAt: "2030-01-01T09:00:00.000Z", finishedAt: "2030-01-01T09:01:00.000Z" },
      ],
      [{ state: "calendar_created", note: null, actor: "automation", at: "2030-01-01T09:30:00.000Z" }],
    );
    expect(s.map((x) => [x.id, x.status])).toEqual([
      ["topic_validation", "succeeded"],
      ["scheduling", "done"],
      ["article_writing", "failed"],
    ]);
    expect(s[2]!.durationMs).toBe(5 * 60_000);
  });

  it("reads an item's runs by calendar item and topic", async () => {
    const c = await item("Run item");
    const t = await topic("Run topic", { status: "scheduled", calendarId: c });
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, calendar_ids) values (gen_random_uuid(), 'draft_topic_flow', ${c}, 'succeeded', 'flow', array[${c}::text])`);
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, topic_ids) values (gen_random_uuid(), 'validate_calendar_topic_flow', ${t}, 'succeeded', 'flow', array[${t}::text])`);
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by) values (gen_random_uuid(), 'draft_topic_flow', 'other', 'succeeded', 'flow')`);
    const { runs } = await ws.rowDetailRecords({ calendarId: c, topicId: t }, db);
    expect(runs.map((r) => r.flow).sort()).toEqual(["draft_topic_flow", "validate_calendar_topic_flow"]);
  });
});

describe("planner date move", () => {
  const actor = { id: "admin", role: "admin" as const, label: "admin@example.com" };
  const now = new Date("2030-01-01T06:00:00Z");

  it("changes the date only: no draft, no schedule, an event and a person's date", async () => {
    const c = await item("Move me", { date: "2030-01-05" });
    await move.moveItemDate(c, "2030-01-07", actor, { db, now });
    const [r] = rowsOf<{ target_date: string; schedule_origin: string; pipeline_state: string; post_id: string | null }>(
      await db.execute(sql`select target_date::text as target_date, schedule_origin, pipeline_state, post_id from seo_editorial_calendar where id = ${c}`),
    );
    expect(r).toMatchObject({ target_date: "2030-01-07", schedule_origin: "person", pipeline_state: "calendar_created", post_id: null });
    expect(kickoff).not.toHaveBeenCalled();
    const events = rowsOf<{ note: string }>(await db.execute(sql`select note from seo_calendar_events where calendar_id = ${c}`));
    expect(events.map((e) => e.note)).toEqual(["Date moved to 2030-01-07 on the planner."]);
  });

  it("refuses a past day, a scheduled or published post and a full day", async () => {
    const c = await item("Past", { date: "2030-01-05" });
    await expect(move.moveItemDate(c, "2029-12-31", actor, { db, now })).rejects.toThrow(/today or a later day/);
    const [p] = rowsOf<{ id: string }>(
      await db.execute(sql`insert into post (title, slug, collection, description, category, content_type, status, published_at, author_id, body) values ('Out soon', 'out-soon', 'blog', 'd', 'devops', 'article', 'scheduled', '2030-01-06T03:30:00Z', 'admin', 'x') returning id`),
    );
    const s = await item("Scheduled", { date: "2030-01-06", state: "scheduled" });
    await db.execute(sql`update seo_editorial_calendar set post_id = ${p!.id} where id = ${s}`);
    await expect(move.moveItemDate(s, "2030-01-08", actor, { db, now })).rejects.toThrow(/Reschedule/);
    await settings.saveEditorialSettings({ ...(await settings.getEditorialSettings()), limits: { perDay: 1, perWeek: null, minGapMinutes: null } }, { id: "admin", label: "admin" });
    await expect(move.moveItemDate(c, "2030-01-06", actor, { db, now })).rejects.toThrow(/That day already has/);
    const [r] = rowsOf<{ target_date: string }>(await db.execute(sql`select target_date::text as target_date from seo_editorial_calendar where id = ${c}`));
    expect(r!.target_date).toBe("2030-01-05");
  });

  it("two items dragged to the same day at once: the day's limit still holds (KAN-188 finding 12)", async () => {
    await settings.saveEditorialSettings({ ...(await settings.getEditorialSettings()), limits: { perDay: 1, perWeek: null, minGapMinutes: null } }, { id: "admin", label: "admin" });
    const a = await item("Race A", { date: "2030-01-05" });
    const b = await item("Race B", { date: "2030-01-09" });
    const out = await Promise.allSettled([move.moveItemDate(a, "2030-01-07", actor, { db, now }), move.moveItemDate(b, "2030-01-07", actor, { db, now })]);
    expect(out.map((o) => o.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((out.find((o) => o.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/That day already has/);
    const days = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar where id in (${a}, ${b}) and target_date = '2030-01-07'`));
    expect(days[0]!.n).toBe(1);
  });
});
