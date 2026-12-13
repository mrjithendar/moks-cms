/**
 * D-188: an editorial calendar row's stored `status` follows its `pipeline_state` (lib/editorial/calendar-status.ts),
 * through moveTo() and reconcileCalendar(), and migration 0085 repairs the rows written before.
 *
 * Mocked vs live: REAL PGlite Postgres with every migration, the pipeline's moveTo and the calendar's reconcile; nothing
 * external is called.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const { correctedStatus, STATUS_RULES } = await import("@/lib/editorial/calendar-status");
const { moveTo, PIPELINE_STATES } = await import("@/lib/editorial/pipeline");
const { STATUSES, reconcileCalendar } = await import("@/lib/seo-intel/calendar");

let db: Db;
let postId: string;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug: "a-draft", title: "A draft written for the calendar", description: "d", body: "## Section\n\nText.", category: "kubernetes", tags: [], contentType: "tutorial", status: "draft", authorId: "admin" })
    .returning();
  postId = p!.id;
});
afterEach(() => setDbForTests(undefined));

async function item(status: string, pipelineState: string, withPost = true): Promise<string> {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_editorial_calendar (title, kind, status, pipeline_state, post_id)
      values (${`Item ${status} ${pipelineState} ${crypto.randomUUID()}`}, 'editorial', ${status}, ${pipelineState}, ${withPost ? postId : null}) returning id`),
  );
  return r!.id;
}
const statusOf = async (id: string) => rowsOf<{ status: string }>(await db.execute(sql`select status from seo_editorial_calendar where id = ${id}`))[0]!.status;

describe("the status rules (pure)", () => {
  it("corrects the contradictions seen live and leaves agreeing or unlisted pairs alone", () => {
    expect(correctedStatus("generation_failed", "drafting", true)).toBe("approved");
    expect(correctedStatus("research_failed", "drafting", true)).toBe("approved");
    expect(correctedStatus("validation_failed", "in_review", true)).toBe("drafting");
    expect(correctedStatus("article_drafted", "drafting", true)).toBe("in_review");
    expect(correctedStatus("article_research", "approved", true)).toBe("drafting");
    // agreeing, unlisted, or owned elsewhere
    expect(correctedStatus("generation_failed", "in_review", true)).toBeNull(); // a written draft an Improve run failed on
    expect(correctedStatus("validation_failed", "drafting", true)).toBeNull();
    expect(correctedStatus("calendar_created", "drafting", true)).toBeNull();
    expect(correctedStatus("cancelled", "in_review", true)).toBeNull();
    for (const state of PIPELINE_STATES) {
      expect(correctedStatus(state, "published", true)).toBeNull();
      expect(correctedStatus(state, "dropped", true)).toBeNull();
      // never "drafting" / "in_review" without a post (reconcileCalendar sends those back to "approved")
      expect(["drafting", "in_review"]).not.toContain(correctedStatus(state, "approved", false));
    }
  });

  it("only names known pipeline states and statuses", () => {
    for (const [state, rule] of Object.entries(STATUS_RULES)) {
      expect(PIPELINE_STATES).toContain(state);
      expect(STATUSES).toContain(rule!.to);
      for (const s of rule!.contradicts) expect(STATUSES).toContain(s);
      expect(rule!.contradicts).not.toContain(rule!.to);
    }
  });
});

describe("moveTo keeps the status with the pipeline state", () => {
  it("drafting → generation_failed becomes approved; a retry drafts again", async () => {
    const id = await item("drafting", "article_research");
    await moveTo(id, "generation_failed", { actor: "test", db, note: "The agent failed." });
    expect(await statusOf(id)).toBe("approved");
    await moveTo(id, "article_research", { actor: "test", db });
    expect(await statusOf(id)).toBe("drafting");
  });

  it("in_review → validation_failed becomes drafting, and back to in_review once checked again", async () => {
    const id = await item("in_review", "images_generated");
    await moveTo(id, "validation_failed", { actor: "test", db, note: "sources.0.title: Too small" });
    expect(await statusOf(id)).toBe("drafting");
    await moveTo(id, "images_generated", { actor: "test", db, note: "Edited: checking it again." });
    expect(await statusOf(id)).toBe("in_review");
    await moveTo(id, "content_validated", { actor: "test", db });
    expect(await statusOf(id)).toBe("in_review");
  });

  it("corrects a contradiction on a move to the same state, and never touches dropped or published rows", async () => {
    const same = await item("in_review", "validation_failed");
    await moveTo(same, "validation_failed", { actor: "test", db, note: "still failing" });
    expect(await statusOf(same)).toBe("drafting");
    const dropped = await item("dropped", "article_research");
    await moveTo(dropped, "generation_failed", { actor: "test", db });
    expect(await statusOf(dropped)).toBe("dropped");
    const published = await item("published", "scheduled");
    await moveTo(published, "publish_failed", { actor: "test", db });
    expect(await statusOf(published)).toBe("published");
  });

  it("leaves the status alone when a `from` guard refuses the move", async () => {
    const id = await item("in_review", "article_drafted");
    expect(await moveTo(id, "validation_failed", { actor: "test", db, from: ["images_generated"] })).toBe(false);
    expect(await statusOf(id)).toBe("in_review");
  });
});

describe("reconcileCalendar corrects a status a writer set without moving the state", () => {
  it("fixes the one item asked for, or every item", async () => {
    const a = await item("drafting", "generation_failed");
    const b = await item("in_review", "validation_failed");
    await reconcileCalendar(a);
    expect([await statusOf(a), await statusOf(b)]).toEqual(["approved", "in_review"]);
    await reconcileCalendar();
    expect(await statusOf(b)).toBe("drafting");
  });
});

// --- Migration 0085 --------------------------------------------------------------------------------------------------

const statements = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
const up = async () => { for (const s of statements("../src/db/migrations/0085_calendar_status_sync.sql")) await db.execute(sql.raw(s)); };
const down = async () => { for (const s of statements("../src/db/rollback/0085_calendar_status_sync.down.sql")) await db.execute(sql.raw(s)); };

describe("migration 0085 (D-188)", () => {
  it("repairs exactly the rows the rules call contradictions, rolls back, and applies again without changes", async () => {
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0085_calendar_status_sync.sql'`))).toHaveLength(1);
    await down();
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0085_calendar_status_sync.sql'`))).toEqual([]);
    const seeded: { id: string; state: string; status: string; withPost: boolean }[] = [];
    for (const state of PIPELINE_STATES) for (const status of STATUSES) for (const withPost of [true, false]) seeded.push({ id: await item(status, state, withPost), state, status, withPost });
    await up();
    const after = new Map(rowsOf<{ id: string; status: string }>(await db.execute(sql`select id, status from seo_editorial_calendar`)).map((r) => [r.id, r.status]));
    let changed = 0;
    for (const s of seeded) {
      const want = correctedStatus(s.state, s.status, s.withPost) ?? s.status;
      expect({ ...s, after: after.get(s.id) }).toEqual({ ...s, after: want });
      if (want !== s.status) changed++;
    }
    expect(changed).toBeGreaterThan(0);
    await down();
    expect(after.get(seeded[0]!.id)).toBe(await statusOf(seeded[0]!.id)); // a data repair: rollback keeps it
    const before = JSON.stringify(rowsOf(await db.execute(sql`select id, status from seo_editorial_calendar order by id`)));
    await up();
    expect(JSON.stringify(rowsOf(await db.execute(sql`select id, status from seo_editorial_calendar order by id`)))).toBe(before);
  });
});
