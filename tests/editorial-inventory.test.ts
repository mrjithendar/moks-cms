import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const cal = await import("@/lib/seo-intel/calendar");
const inv = await import("@/lib/editorial/inventory");

/** KAN-170 (D-398): reading the calendar never writes; the inventory is read only and its plan is a dry run. */

let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

async function item(title: string, over: { status?: string; state?: string; postId?: string | null; brief?: Record<string, unknown>; targetDate?: string; pipelineAt?: string } = {}) {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_editorial_calendar (fingerprint, title, status, kind, brief, evidence, pipeline_state, post_id, target_date, pipeline_at)
      values (${`t:${title}`}, ${title}, ${over.status ?? "approved"}, 'editorial_idea', ${JSON.stringify(over.brief ?? {})}::jsonb, '[]'::jsonb,
        ${over.state ?? "calendar_created"}, ${over.postId ?? null}::uuid, ${over.targetDate ?? null}::date, ${over.pipelineAt ?? new Date().toISOString()}::timestamptz)
      returning id`),
  );
  return r!.id;
}
async function post(slug: string, over: { status?: string; deleted?: boolean; collection?: string } = {}) {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: over.collection ?? "blog", slug, title: `Post ${slug}`, description: "d", body: "b", category: "devops", contentType: "tutorial", status: (over.status ?? "published") as "published", publishedAt: new Date("2026-12-01T00:00:00Z"), authorId: "admin", deletedAt: over.deleted ? new Date() : null })
    .returning();
  return p!.id;
}
const rowsOfItems = async () => JSON.stringify(rowsOf(await db.execute(sql`select * from seo_editorial_calendar order by id`)));

describe("Calendar reads never write (G-PERF-1)", () => {
  it("listCalendar and getItem succeed with the session read only and change no row", async () => {
    const gone = await post("deleted-one", { deleted: true });
    const live = await post("live-one");
    const a = await item("Linked to a trashed post", { status: "drafting", state: "article_research", postId: gone });
    await item("Behind its live post", { status: "in_review", state: "ready_for_review", postId: live });
    await item("In review with no post", { status: "in_review", state: "calendar_created" });
    const before = await rowsOfItems();
    await db.execute(sql`set default_transaction_read_only = on`);
    try {
      await cal.listCalendar();
      await cal.listCalendar({ status: "in_review" });
      await cal.getItem(a);
    } finally {
      await db.execute(sql`set default_transaction_read_only = off`);
    }
    expect(await rowsOfItems()).toBe(before);
  });

  it("the worker's reconcile tick does what the read used to do", async () => {
    const gone = await post("deleted-two", { deleted: true });
    const a = await item("Linked to a trashed post", { status: "approved", postId: gone });
    const { calendarReconcileTick } = await import("@/lib/scheduler");
    await calendarReconcileTick();
    expect(rowsOf<{ post_id: string | null }>(await db.execute(sql`select post_id from seo_editorial_calendar where id = ${a}`))[0]!.post_id).toBeNull();
  });
});

const NOW = "2026-12-16T09:00:00.000Z";
const base = (): import("@/lib/editorial/inventory").Snapshot => ({ now: NOW, items: [], posts: [], drafts: [], runs: [], topics: [], gitFiles: null, truncated: [] });
const it0 = (id: string, over: Partial<import("@/lib/editorial/inventory").ItemRow> = {}) => ({
  id,
  title: `Item ${id}`,
  status: "approved",
  pipeline_state: "calendar_created",
  post_id: null,
  target_date: null,
  pipeline_at: NOW,
  trashed: false,
  source: null,
  git_collection: null,
  git_slug: null,
  ...over,
});
const p0 = (id: string, over: Partial<import("@/lib/editorial/inventory").PostRow> = {}) => ({ id, collection: "blog", slug: id, title: `Post ${id}`, status: "published", deleted: false, ...over });
const cats = (s: import("@/lib/editorial/inventory").Snapshot) => inv.classify(s).map((f) => `${f.category}:${f.id}`);

describe("inventory classifier", () => {
  it("a published item whose post is in the trash is for the owner, not the tick (known failure: post trashed but item published)", () => {
    const s = { ...base(), items: [it0("i1", { status: "published", pipeline_state: "published", post_id: "p1" })], posts: [p0("p1", { deleted: true })] };
    expect(cats(s)).toEqual(["published_item_post_gone:i1"]);
    expect(inv.CATEGORIES.published_item_post_gone.resolution).toBe("owner");
  });

  it("an unpublished item linked to a trashed or missing post is cleared by the tick", () => {
    const s = { ...base(), items: [it0("i1", { post_id: "p1" }), it0("i2", { post_id: "nope" })], posts: [p0("p1", { deleted: true, status: "draft" })] };
    expect(cats(s)).toEqual(["item_post_deleted:i1", "item_post_deleted:i2"]);
  });

  it("finds an item behind its live post, a post-less in-review item and a status that contradicts its state", () => {
    const s = {
      ...base(),
      items: [it0("i1", { status: "in_review", pipeline_state: "ready_for_review", post_id: "p1" }), it0("i2", { status: "in_review" }), it0("i3", { status: "approved", pipeline_state: "ready_for_review", post_id: "p3" })],
      posts: [p0("p1"), p0("p3", { status: "draft" })],
    };
    expect(cats(s)).toEqual(["item_behind_published_post:i1", "in_progress_without_post:i2", "status_mismatch:i3"]);
  });

  it("a published item with a draft post, a post in two items, and an article with no item", () => {
    const s = {
      ...base(),
      items: [it0("i1", { status: "published", pipeline_state: "published", post_id: "p1" }), it0("i2", { status: "in_review", pipeline_state: "ready_for_review", post_id: "p2" }), it0("i3", { status: "in_review", pipeline_state: "ready_for_review", post_id: "p2" })],
      posts: [p0("p1", { status: "draft" }), p0("p2", { status: "draft" }), p0("p4"), p0("page", { collection: "pages" })],
    };
    expect(cats(s)).toEqual(["published_item_post_unpublished:i1", "post_in_several_items:p2", "post_without_item:p4"]);
  });

  it("ignores dropped and trashed items, and a dropped item does not count as the post's item", () => {
    const s = { ...base(), items: [it0("i1", { status: "dropped", post_id: "gone" }), it0("i2", { trashed: true, status: "dropped", post_id: "p1" })], posts: [p0("p1")] };
    expect(cats(s)).toEqual(["post_without_item:p1"]);
  });

  it("scheduled items past their date and items idle in a failed state", () => {
    const s = {
      ...base(),
      items: [
        it0("i1", { status: "in_review", pipeline_state: "scheduled", post_id: "p1", target_date: "2026-12-10" }),
        it0("i2", { status: "in_review", pipeline_state: "scheduled", post_id: "p2", target_date: "2026-12-15" }),
        it0("i3", { pipeline_state: "generation_failed", pipeline_at: "2026-12-01T00:00:00.000Z" }),
        it0("i4", { pipeline_state: "generation_failed", pipeline_at: "2026-12-15T00:00:00.000Z" }),
      ],
      posts: [p0("p1", { status: "draft" }), p0("p2", { status: "draft" })],
    };
    expect(cats(s)).toEqual(["scheduled_overdue:i1", "failed_item_idle:i3"]);
  });

  it("open drafts without their post or item, stuck generating drafts and stale runs", () => {
    const d = (id: string, over: Partial<import("@/lib/editorial/inventory").DraftRow>) => ({ id, kind: "new_article", status: "ready_for_review", article_id: null, calendar_id: null, owned_by_run: true, updated_at: NOW, has_active_run: false, ...over });
    const s = {
      ...base(),
      items: [it0("i1", { status: "dropped" })],
      posts: [p0("p1", { deleted: true })],
      drafts: [
        d("d1", { article_id: "p1" }),
        d("d2", { calendar_id: "i1" }),
        d("d3", { status: "generating", updated_at: "2026-12-16T07:00:00.000Z" }),
        d("d4", { status: "generating", updated_at: "2026-12-16T07:00:00.000Z", has_active_run: true }),
        d("d5", { status: "generating", updated_at: "2026-12-16T08:50:00.000Z" }),
        d("d6", { status: "generating", updated_at: "2026-12-16T07:00:00.000Z", owned_by_run: false }),
      ],
      runs: [
        { run_id: "r1", flow_name: "draft_topic_flow", status: "queued", draft_id: null, started_at: "2026-12-16T06:00:00.000Z", updated_at: "2026-12-16T06:00:00.000Z" },
        { run_id: "r2", flow_name: "draft_topic_flow", status: "running", draft_id: null, started_at: "2026-12-16T06:00:00.000Z", updated_at: "2026-12-16T08:59:00.000Z" },
      ],
      topics: [{ id: "t1", status: "scheduled", calendar_id: "00000000-0000-0000-0000-000000000000" }],
    };
    expect(cats(s)).toEqual(["draft_post_missing:d1", "draft_item_missing:d2", "draft_generating_without_run:d3", "stale_active_run:r1", "topic_item_missing:t1"]);
  });

  it("Git items: no post, a renamed slug (known failure), and repository files compared with posts and items", () => {
    const git = (id: string, slug: string, postId: string | null) => it0(id, { source: "git", git_collection: "blog", git_slug: slug, post_id: postId, status: "published", pipeline_state: "published" });
    const s = {
      ...base(),
      items: [git("i1", "old-slug", "p1"), git("i2", "lost", null), git("i3", "kept", "p3")],
      posts: [p0("p1", { slug: "new-slug" }), p0("p3", { slug: "kept" }), p0("p4", { slug: "no-item" })],
      gitFiles: inv.gitFilesOf(["content/blog/new-slug.mdx", "content/blog/kept.mdx", "content/blog/no-item.mdx", "content/news/not-pushed.mdx", "content/pages/about.mdx", "content/blog/readme.md"]),
    };
    expect(cats(s)).toEqual([
      "post_without_item:p4",
      "git_item_without_post:i2",
      "git_slug_mismatch:i1",
      "git_file_not_linked:blog/no-item",
      "git_file_not_linked:news/not-pushed",
      "git_item_without_file:i1",
      "git_item_without_file:i2",
    ]);
  });

  it("the plan is a dry run grouped by category, and a clean snapshot has nothing to fix", () => {
    const clean = inv.buildReport({ ...base(), items: [it0("i1", { status: "published", pipeline_state: "published", post_id: "p1" })], posts: [p0("p1")] });
    expect(clean).toMatchObject({ readOnly: true, dryRun: true, findings: [], plan: [] });
    expect(inv.renderInventoryMarkdown(clean)).toContain("Nothing to fix.");
    const r = inv.buildReport({ ...base(), items: [it0("i1", { post_id: "x" }), it0("i2", { post_id: "y" })] });
    expect(r.plan).toEqual([{ category: "item_post_deleted", count: 2, ids: ["i1", "i2"], resolution: "automatic", action: inv.CATEGORIES.item_post_deleted.plan }]);
    expect(r.counts.item_post_deleted).toBe(2);
    expect(inv.renderInventoryMarkdown(r)).toContain("Nothing was changed");
  });
});

describe("inventory against a database", () => {
  it("reads every category through a read-only transaction, page by page, and changes nothing", async () => {
    const gone = await post("trashed-but-item-published", { deleted: true });
    const renamed = await post("renamed-slug");
    const linked = await item("Published, post trashed", { status: "published", state: "published", postId: gone });
    const git = await item("Git article renamed", { status: "published", state: "published", postId: renamed, brief: { source: "git", collection: "blog", slug: "original-slug" } });
    for (let n = 0; n < 5; n++) await item(`Filler ${n}`);
    const before = await rowsOfItems();
    const queries: string[] = [];
    const snapshot = await db.transaction(async (tx) => {
      await tx.execute(sql`set transaction read only`);
      return inv.readSnapshot(async <T,>(text: string) => {
        queries.push(text);
        return rowsOf<T>(await tx.execute(sql.raw(text)));
      }, { pageSize: 2 });
    });
    expect(snapshot.items).toHaveLength(7);
    expect(queries.filter((q) => q.includes("from seo_editorial_calendar")).length).toBe(4); // 2 + 2 + 2 + 1
    expect(queries.every((q) => /^\s*select/i.test(q))).toBe(true);
    const report = inv.buildReport(snapshot);
    expect(report.findings.map((f) => `${f.category}:${f.id}`)).toEqual(expect.arrayContaining([`published_item_post_gone:${linked}`, `git_slug_mismatch:${git}`]));
    expect((await inv.readInventory(db)).counts.git_slug_mismatch).toBe(1);
    expect(await rowsOfItems()).toBe(before);
  });

  it("marks a table truncated past maxRows", async () => {
    for (let n = 0; n < 3; n++) await item(`Row ${n}`);
    const r = await inv.readInventory(db, { pageSize: 1, maxRows: 2 });
    expect(r.truncated).toEqual(["seo_editorial_calendar"]);
    expect(r.totals.items).toBe(2);
  });
});

describe("inventory over the MCP callback", () => {
  it("answers counts, the dry-run plan and capped findings without changing anything", async () => {
    const CB = "c".repeat(40);
    Object.assign(process.env, { SEO_AGENT_CALLBACK_TOKEN: CB, SITE_URL: "https://jithendar.com" });
    const { handleCallback } = await import("@/lib/seo-agent/internal-server");
    const cb = (path: string) => handleCallback("GET", `/internal/seo-agent${path}`, `Bearer ${CB}`, undefined, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB });
    const gone = await post("trashed-for-mcp", { deleted: true });
    const a = await item("Published, post trashed (MCP)", { status: "published", state: "published", postId: gone });
    for (let n = 0; n < 3; n++) await item(`In review ${n}`, { status: "in_review", state: "calendar_created" });
    const before = await rowsOfItems();
    const res = await cb("/mcp-calendar/inventory?limit=2");
    expect(res.status).toBe(200);
    type Cat = { category: string; resolution: string; count: number; findings: { id: string; title: string | null }[] };
    const body = res.body as { read_only: boolean; dry_run: boolean; repo_files_checked: boolean; categories: Cat[] };
    expect([body.read_only, body.dry_run, body.repo_files_checked]).toEqual([true, true, false]);
    const by = Object.fromEntries(body.categories.map((c) => [c.category, c]));
    expect(by.published_item_post_gone).toMatchObject({ resolution: "owner", count: 1, findings: [{ id: a, title: "Published, post trashed (MCP)" }] });
    expect(by.in_progress_without_post!.count).toBe(3);
    expect(by.in_progress_without_post!.findings).toHaveLength(2); // capped by limit
    expect(await rowsOfItems()).toBe(before);
    const one = (await cb("/mcp-calendar/inventory?category=published_item_post_gone")).body as { categories: Cat[] };
    expect(one.categories.map((c) => c.category)).toEqual(["published_item_post_gone"]);
    expect((await cb("/mcp-calendar/inventory?category=nope")).status).toBe(400);
    expect((await handleCallback("GET", "/internal/seo-agent/mcp-calendar/inventory", undefined, undefined, { SEO_AGENT_CALLBACK_TOKEN: CB })).status).toBe(401);
  });
});

describe("editorial-inventory script", () => {
  it("lists the site repository's article files by name only", async () => {
    const { listContentFiles } = await import("../scripts/editorial-inventory");
    const files = inv.gitFilesOf(listContentFiles("tests/fixtures/site"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((f) => (inv.ARTICLE_COLLECTIONS as readonly string[]).includes(f.collection))).toBe(true);
    expect(files).toContainEqual({ collection: "blog", slug: "roboshop-ai-microservices" });
    expect(() => listContentFiles("tests/no-such-site")).toThrow(/content/);
  });
});
