import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const lifecycle = await import("@/lib/editorial/topic-lifecycle");
const ranking = await import("@/lib/editorial/ranking");
const drafts = await import("@/lib/seo-intel/drafts");
const adminBar = await import("@/lib/admin-bar-server");
const cal = await import("@/lib/seo-intel/calendar");

/** KAN-104: content calendar gaps found in the review, fixed. */

let db: Db;
const env = { ...process.env };
const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  delete process.env.SITE_URL;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  // Nothing here should reach the agent; anything that tries gets "down".
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } }));
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

/** An item as the old suggestion paths wrote it: no date, no post, status suggested. */
async function leftover(title: string, brief: Record<string, unknown> = { source: "editorial" }, over: { category?: string | null; status?: string } = {}) {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_editorial_calendar (fingerprint, title, status, kind, category, brief, evidence, created_at)
      values (${`auto:${title}`}, ${title}, ${over.status ?? "suggested"}, 'editorial_idea', ${over.category === undefined ? "devops" : over.category}, ${JSON.stringify(brief)}::jsonb, '[]'::jsonb, ${"2026-12-07T06:00:00Z"}::timestamptz)
      returning id`),
  );
  return r!.id;
}

type Item = { status: string; pipeline_state: string; pipeline_note: string | null; target_date: string | null; fingerprint: string | null };
const item = async (id: string) => rowsOf<Item>(await db.execute(sql`select status, pipeline_state, pipeline_note, target_date::text, fingerprint from seo_editorial_calendar where id = ${id}`))[0]!;

/** An item with a draft post, published now. */
async function publishedItem(title: string) {
  const id = await leftover(title, { source: "manual" }, { status: "approved" });
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`update post set status = 'published', published_at = now() where id = ${postId}`);
  return { id, postId };
}

describe("content calendar gaps (KAN-104)", () => {
  it("a deleted published item stays deleted when the calendar is reconciled again", async () => {
    const { id } = await publishedItem("Serving models with vLLM");
    await cal.reconcileCalendar(); // the worker tick (KAN-170: reading the calendar no longer reconciles)
    expect((await item(id)).status).toBe("published");
    await cal.deleteItem(id, "admin@example.com");
    await cal.reconcileCalendar();
    await cal.listCalendar();
    expect(await item(id)).toMatchObject({ status: "dropped", pipeline_state: "cancelled" });
  });

  it("closes an article draft that still waits for review once its post was published another way, not a later revision", async () => {
    const id = await leftover("CI/CD tools compared", { source: "manual" }, { status: "approved" });
    const { postId } = await cal.createDraftFromItem(id, ADMIN);
    const ins = (status: string, at: string) =>
      db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id, created_at) values (${postId}, 'blog', 'new_article', ${status}, 1, '{}'::jsonb, ${id}, ${at}::timestamptz) returning id`);
    const [stale] = rowsOf<{ id: string }>(await ins("ready_for_review", "2026-12-04T05:19:00Z"));
    await db.execute(sql`update post set status = 'published', published_at = '2026-12-04T06:45:00Z' where id = ${postId}`);
    await cal.reconcileCalendar(); // the worker tick (KAN-170)
    const st = async (d: string) => rowsOf<{ status: string; failure_reason: string | null }>(await db.execute(sql`select status, failure_reason from seo_drafts where id = ${d}`))[0]!;
    expect(await st(stale!.id)).toMatchObject({ status: "superseded", failure_reason: cal.PUBLISHED_ELSEWHERE });
    // A draft made after publication (Improve on the live article) is a real revision: it stays.
    const [later] = rowsOf<{ id: string }>(await ins("ready_for_review", "2026-12-05T00:00:00Z"));
    await cal.reconcileCalendar();
    expect((await st(later!.id)).status).toBe("ready_for_review");
  });

  it("the review queue and its badge leave out drafts of a post in the trash", async () => {
    const { id, postId } = await publishedItem("Top AI startups");
    await db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id) values (${postId}, 'blog', 'optimize', 'ready_for_review', 1, '{}'::jsonb, ${id})`);
    expect(await adminBar.reviewCount(db)).toBe(1);
    const listed = async () => JSON.stringify(await drafts.reviewQueue()).includes("Top AI startups");
    expect(await listed()).toBe(true);
    await db.execute(sql`update post set deleted_at = now() where id = ${postId}`);
    expect(await adminBar.reviewCount(db)).toBe(0);
    expect(await listed()).toBe(false);
  });

  it("a topic whose calendar item was deleted can be restored, and loses the link so it can be planned again", async () => {
    const calId = await leftover("Cilium network policies", { source: "discovery" });
    await db.execute(sql`update seo_editorial_calendar set target_date = '2027-07-01' where id = ${calId}`);
    const [t] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation_status, calendar_id) values ('cil', 'Cilium network policies', 'scheduled', 'valid', ${calId}) returning id`));
    // While its item is on the calendar it cannot be restored.
    await expect(ranking.decideTopic(t!.id, "restore", "", { id: "admin", label: "admin@example.com" })).rejects.toMatchObject({ status: 409 });
    await cal.deleteItem(calId, "admin@example.com");
    expect((await lifecycle.readTopics({}, db)).rows[0]!.stage).toBe("removed");
    await ranking.decideTopic(t!.id, "restore", "", { id: "admin", label: "admin@example.com" });
    const [r] = rowsOf<{ status: string; validation_status: string; calendar_id: string | null }>(await db.execute(sql`select status, validation_status, calendar_id from seo_topic_candidates where id = ${t!.id}`));
    expect(r).toEqual({ status: "new", validation_status: "new", calendar_id: null });
    expect((await lifecycle.readTopics({}, db)).rows[0]!.stage).toBe("not_validated");
  });

  it("gives each topic the editorial time zone's day", async () => {
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, first_seen_at) values ('early', 'Seen at 02:00 IST', '2026-12-12T20:30:00Z')`);
    const { rows } = await lifecycle.readTopics({}, db);
    expect(rows.find((r) => r.title === "Seen at 02:00 IST")!.firstSeenDay).toBe("2026-12-13");
  });
});
