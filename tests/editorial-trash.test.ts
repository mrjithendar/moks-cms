import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const trash = await import("@/lib/editorial/trash");
const lifecycle = await import("@/lib/editorial/topic-lifecycle");
const posts = await import("@/lib/posts");
const cal = await import("@/lib/seo-intel/calendar");

/** D-220 (KAN-106): a topic, its calendar item and its article share the trash. */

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

/** A dated calendar item with a written draft post and a linked topic. `published`: the post is live. */
async function setup(title: string, published = false) {
  const id = await cal.createItem({ title });
  await db.execute(sql`update seo_editorial_calendar set target_date = '2027-07-01', target_time = '09:00', status = 'approved' where id = ${id}`);
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  if (published) await db.execute(sql`update post set status = 'published', published_at = now() - interval '1 day' where id = ${postId}`);
  const [t] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation_status, calendar_id) values (${`fp:${title}`}, ${title}, 'scheduled', 'valid', ${id}) returning id`));
  return { id, postId, topicId: t!.id };
}
const topic = async (id: string) => rowsOf<{ status: string; trashed_status: string | null }>(await db.execute(sql`select status, trashed_status from seo_topic_candidates where id = ${id}`))[0]!;
const itemRow = async (id: string) => rowsOf<{ status: string; target_date: string | null; trashed: boolean; post_id: string | null }>(await db.execute(sql`select status, target_date::text, trashed_at is not null as trashed, post_id from seo_editorial_calendar where id = ${id}`))[0]!;
const postRow = async (id: string) => rowsOf<{ status: string; deleted: boolean }>(await db.execute(sql`select status, deleted_at is not null as deleted from post where id = ${id}`))[0];

describe("topics and articles share the trash (D-220)", () => {
  it("an article trashed in Posts takes its item and topic to the trash; restoring it brings both back as they were", async () => {
    const { id, postId, topicId } = await setup("Kubernetes pod disruption budgets");
    const before = await itemRow(id);
    await posts.trashPost(ADMIN, postId);
    expect(await itemRow(id)).toMatchObject({ status: "dropped", trashed: true, post_id: postId });
    expect(await topic(topicId)).toEqual({ status: "trashed", trashed_status: "scheduled" });
    // Topics: under Trash, not under All. Reading the calendar keeps the link to the trashed post.
    await cal.listCalendar();
    expect((await itemRow(id)).post_id).toBe(postId);
    const list = await lifecycle.listTopics({}, db);
    expect(list.counts).toMatchObject({ all: 0, trash: 1 });
    expect(list.rows).toEqual([]);
    expect((await lifecycle.listTopics({ status: "trash" }, db)).rows[0]).toMatchObject({ id: topicId, stage: "trashed" });

    await posts.restorePost(ADMIN, postId);
    expect(await itemRow(id)).toEqual({ ...before, trashed: false });
    expect(await topic(topicId)).toEqual({ status: "scheduled", trashed_status: null });
  });

  it("an article deleted forever from the trash deletes its topic for good", async () => {
    const { id, postId, topicId } = await setup("Helm chart unit testing");
    await posts.trashPost(ADMIN, postId);
    await posts.deletePostPermanently(ADMIN, postId);
    expect(await postRow(postId)).toBeUndefined();
    expect(await topic(topicId)).toEqual({ status: "deleted", trashed_status: null });
    expect(await itemRow(id)).toMatchObject({ status: "dropped", trashed: false });
    expect((await lifecycle.listTopics({ status: "trash" }, db)).rows).toEqual([]);
  });

  it("Topics → Delete moves a published topic and its live article to the trash; Restore and Delete forever follow", async () => {
    const { id, postId, topicId } = await setup("Gateway API and Istio", true);
    await lifecycle.deleteTopic(topicId, ADMIN, db);
    expect(await postRow(postId)).toEqual({ status: "published", deleted: true }); // off the site
    expect(await topic(topicId)).toMatchObject({ status: "trashed" });
    expect((await itemRow(id)).trashed).toBe(true);
    await expect(lifecycle.deleteTopic(topicId, ADMIN, db)).rejects.toMatchObject({ status: 409 });

    await trash.restoreTopic(topicId, ADMIN);
    expect(await postRow(postId)).toEqual({ status: "published", deleted: false });
    expect(await topic(topicId)).toMatchObject({ status: "scheduled" });
    expect((await itemRow(id)).trashed).toBe(false);

    await expect(trash.deleteTopicForever(topicId, ADMIN)).rejects.toMatchObject({ status: 409 }); // trash first
    await lifecycle.deleteTopic(topicId, ADMIN, db);
    await trash.deleteTopicForever(topicId, ADMIN);
    expect(await postRow(postId)).toBeUndefined();
    expect((await topic(topicId)).status).toBe("deleted");
  });

  it("a topic with no calendar item, and an item with no article, go to the trash and back on their own", async () => {
    const [t] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation_status) values ('lone', 'A lone topic', 'new', 'held') returning id`));
    await lifecycle.deleteTopic(t!.id, ADMIN, db);
    expect(await topic(t!.id)).toEqual({ status: "trashed", trashed_status: "new" });
    await trash.restoreTopic(t!.id, ADMIN);
    expect(await topic(t!.id)).toEqual({ status: "new", trashed_status: null });

    const item = await cal.createItem({ title: "An idea with nothing written" });
    const [it] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, calendar_id) values ('idea', 'An idea with nothing written', 'scheduled', ${item}) returning id`));
    const { removeFromCalendar } = await import("@/lib/editorial/calendar-delete");
    await removeFromCalendar(item, ADMIN, "test");
    expect((await itemRow(item)).trashed).toBe(true);
    expect((await topic(it!.id)).status).toBe("trashed");
    await trash.deleteTopicForever(it!.id, ADMIN);
    expect(await itemRow(item)).toMatchObject({ status: "dropped", trashed: false });
    expect((await topic(it!.id)).status).toBe("deleted");
  });

  it("KAN-116: a topic whose calendar item was deleted before D-220 goes to the trash alone, without 'Calendar item not found'", async () => {
    const { id, postId, topicId } = await setup("Next.js vs Traefik", true);
    // Deleted from the calendar the old way: dropped, no trash marks; the published article stayed on the site.
    await db.execute(sql`update seo_editorial_calendar set status = 'dropped' where id = ${id}`);
    await lifecycle.deleteTopic(topicId, ADMIN, db);
    expect(await topic(topicId)).toEqual({ status: "trashed", trashed_status: "scheduled" });
    expect(await postRow(postId)).toEqual({ status: "published", deleted: false }); // left on the site
    expect(await itemRow(id)).toMatchObject({ status: "dropped", trashed: false });
    // Calendar → Delete on that item: it is already gone.
    await expect(trash.trashTopicOrItem({ itemId: id }, ADMIN)).rejects.toMatchObject({ status: 404 });

    await trash.restoreTopic(topicId, ADMIN);
    expect(await topic(topicId)).toEqual({ status: "scheduled", trashed_status: null });
    await lifecycle.deleteTopic(topicId, ADMIN, db);
    await trash.deleteTopicForever(topicId, ADMIN);
    expect((await topic(topicId)).status).toBe("deleted");
    expect(await postRow(postId)).toEqual({ status: "published", deleted: false });
  });
});
