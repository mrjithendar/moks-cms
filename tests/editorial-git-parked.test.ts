/**
 * D-366: every draft from the site's repository is in the calendar with source git, so Source = GitHub finds it.
 *
 * - REAL: PostgreSQL (PGlite), pushPostFile, the calendar and its workspace list, the editorial tick.
 * - MOCKED: the SEO agent (fetch stub: kickoffs are recorded, nothing runs), R2.
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const { pushPostFile } = await import("@/lib/post-files");
const git = await import("@/lib/editorial/git-import");
const pipeline = await import("@/lib/editorial/pipeline");
const posts = await import("@/lib/posts");
const cal = await import("@/lib/seo-intel/calendar");
const { queryWorkspace } = await import("@/lib/editorial/workspace");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const AUTH = { actor: ADMIN, canPublish: false };
let db: Db;
let kickoffs: { path: string; body: Record<string, unknown> }[] = [];
const env = { ...process.env };

const BODY = "Intro paragraph.\n\n## Why rotate\n\nCertificates expire, and a renewal that nobody watches fails quietly.\n";
const mdx = (slug: string, body = BODY) =>
  `---\ntitle: Rotating cert-manager certificates for ${slug}\nslug: ${slug}\ndescription: A description that is comfortably longer than fifty characters for the schema of ${slug}.\nauthor: admin\ncategory: kubernetes\ncontentType: tutorial\nstatus: draft\n---\n${body}`;

beforeEach(async () => {
  db = await freshDb();
  kickoffs = [];
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    kickoffs.push({ path: new URL(String(url)).pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

/** A draft made from its file without a calendar item, as the content sync and pushes before D-199 made them. */
async function plainDraft(slug: string) {
  const out = await pushPostFile(AUTH, "blog", slug, mdx(slug));
  await db.execute(sql`delete from seo_drafts where calendar_id = ${out.calendar!.id}`);
  await db.execute(sql`delete from seo_editorial_calendar where id = ${out.calendar!.id}`);
  await db.insert(schema.bundledImport).values({ collection: "blog", slug }).onConflictDoNothing();
  kickoffs = [];
  const [p] = await db.select().from(schema.post).where(sql`id = ${out.id}`);
  return p!;
}

const itemsOf = async (postId: string) =>
  rowsOf<{ id: string; pipeline_state: string; status: string; brief: Record<string, unknown>; pipeline_note: string | null }>(
    await db.execute(sql`select id, pipeline_state, status, brief, pipeline_note from seo_editorial_calendar where post_id = ${postId} and status <> 'dropped'`),
  );
const gitRows = async () => (await queryWorkspace({ status: "active", source: "git" }, db)).rows.map((r) => r.postId);

describe("a draft from the repository without a calendar item", () => {
  it("enters the calendar as a Git article when its file is pushed again with a change", async () => {
    const p = await plainDraft("old-draft");
    expect(await itemsOf(p.id)).toEqual([]);
    const out = await pushPostFile(AUTH, "blog", "old-draft", mdx("old-draft", BODY.replace("fails quietly", "fails without a sound")));
    expect(out).toMatchObject({ action: "updated", calendar: { state: "article_drafted" } });
    const [it1] = await itemsOf(p.id);
    expect(it1).toMatchObject({ id: out.calendar!.id, pipeline_state: "article_drafted", status: "in_review", brief: expect.objectContaining({ source: "git", collection: "blog", slug: "old-draft" }) });
    expect((await cal.getItem(it1!.id))?.source).toBe("git");
    expect(kickoffs.map((k) => k.path)).toEqual(["/flows/add_images_to_draft_flow/kickoff"]);
    expect(await gitRows()).toContain(p.id);
  });

  it("is parked as a Git article by a push that changes nothing, with nothing written or started (D-371)", async () => {
    const p = await plainDraft("same-draft");
    const out = await pushPostFile(AUTH, "blog", "same-draft", mdx("same-draft"));
    expect(out).toMatchObject({ action: "unchanged", calendar: { state: "calendar_created" } });
    expect(kickoffs).toEqual([]);
    const [it1] = await itemsOf(p.id);
    expect(it1).toMatchObject({ id: out.calendar!.id, pipeline_state: "calendar_created", brief: expect.objectContaining({ source: "git", git_parked: "unchanged_push" }) });
    const [after] = await db.select().from(schema.post).where(sql`id = ${p.id}`);
    expect(after!.version).toBe(p.version);
    // The same push again answers with the same item and adds nothing.
    const again = await pushPostFile(AUTH, "blog", "same-draft", mdx("same-draft"));
    expect(again).toMatchObject({ action: "unchanged", calendar: { id: out.calendar!.id } });
    expect(await itemsOf(p.id)).toHaveLength(1);
    expect(kickoffs).toEqual([]);
  });

  it("is not parked by an unchanged push when it belongs to another calendar item", async () => {
    const p = await plainDraft("crew-same");
    const id = await cal.createItemWithMeta({ title: "Crew draft" }, { fingerprint: "crew:3", source: "discovery" }, db);
    await db.execute(sql`update seo_editorial_calendar set post_id = ${p.id} where id = ${id}`);
    const out = await pushPostFile(AUTH, "blog", "crew-same", mdx("crew-same"));
    expect(out.action).toBe("unchanged");
    expect(out.calendar).toBeUndefined();
    expect((await itemsOf(p.id)).map((i) => i.id)).toEqual([id]);
  });

  it("keeps its own calendar item when it is a crew draft: the push only updates the post", async () => {
    const p = await plainDraft("crew-draft");
    const id = await cal.createItemWithMeta({ title: "Crew draft" }, { fingerprint: "crew:1", source: "discovery" }, db);
    await db.execute(sql`update seo_editorial_calendar set post_id = ${p.id} where id = ${id}`);
    const out = await pushPostFile(AUTH, "blog", "crew-draft", mdx("crew-draft", BODY.replace("quietly", "silently")));
    expect(out.action).toBe("updated");
    expect(out.calendar).toBeUndefined();
    expect((await itemsOf(p.id)).map((i) => i.id)).toEqual([id]);
    expect(kickoffs).toEqual([]);
  });
});

describe("a create-mode push of a draft with no calendar item (D-369)", () => {
  it("parks it as a Git item without changing the post or spending anything", async () => {
    const p = await plainDraft("api-draft");
    const out = await pushPostFile(AUTH, "blog", "api-draft", mdx("api-draft", BODY.replace("quietly", "silently")), { createOnly: true });
    expect(out).toMatchObject({ action: "exists", id: p.id, calendar: { state: "calendar_created" } });
    const [it1] = await itemsOf(p.id);
    expect(it1).toMatchObject({ id: out.calendar!.id, pipeline_state: "calendar_created", status: "in_review", brief: expect.objectContaining({ source: "git", git_parked: "create_push" }) });
    expect(await gitRows()).toContain(p.id);
    expect(kickoffs).toEqual([]);
    // The post is as it was: create mode never changes an existing post.
    const [after] = await db.select().from(schema.post).where(sql`id = ${p.id}`);
    expect(after!.version).toBe(p.version);
    expect(after!.body).toBe(p.body);
    // A second run adds nothing and answers with the same item.
    const again = await pushPostFile(AUTH, "blog", "api-draft", mdx("api-draft"), { createOnly: true });
    expect(again).toMatchObject({ action: "exists" });
    expect(again.calendar).toBeUndefined();
    expect(await itemsOf(p.id)).toHaveLength(1);
  });

  it("leaves a draft that already has a calendar item as it is", async () => {
    const p = await plainDraft("crew-api-draft");
    const id = await cal.createItemWithMeta({ title: "Crew draft" }, { fingerprint: "crew:2", source: "discovery" }, db);
    await db.execute(sql`update seo_editorial_calendar set post_id = ${p.id} where id = ${id}`);
    expect((await pushPostFile(AUTH, "blog", "crew-api-draft", mdx("crew-api-draft"), { createOnly: true })).calendar).toBeUndefined();
    expect((await itemsOf(p.id)).map((i) => i.id)).toEqual([id]);
    expect(kickoffs).toEqual([]);
  });
});

/** A post made from its file and then published on the site, with no calendar item. */
async function livePost(slug: string, status: "published" | "scheduled" | "archived" = "published") {
  const p = await plainDraft(slug);
  await db.execute(sql`update post set status = ${status}, published_at = '2026-03-02T09:30:00Z' where id = ${p.id}`);
  const [after] = await db.select().from(schema.post).where(sql`id = ${p.id}`);
  return after!;
}

describe("a published article from the repository (D-373)", () => {
  it("is recorded as a Git article at Published by a create-mode push, with the post unchanged and nothing spent", async () => {
    const p = await livePost("live-post");
    const out = await pushPostFile(AUTH, "blog", "live-post", mdx("live-post", BODY.replace("quietly", "silently")), { createOnly: true });
    expect(out).toMatchObject({ action: "exists", id: p.id, status: "published", calendar: { state: "published" } });
    const [it1] = await itemsOf(p.id);
    expect(it1).toMatchObject({ id: out.calendar!.id, status: "published", pipeline_state: "published", pipeline_note: git.GIT_RECORDED_NOTE, brief: expect.objectContaining({ source: "git", git_recorded: "published_push", file: "blog/live-post.mdx" }) });
    const [dates] = rowsOf<{ same: boolean }>(await db.execute(sql`select c.published_at = p.published_at as same from seo_editorial_calendar c join post p on p.id = c.post_id where c.id = ${it1!.id}`));
    expect(dates!.same).toBe(true);
    expect(await gitRows()).toContain(p.id);
    expect(kickoffs).toEqual([]);
    // No draft row and no publish rights: nothing is prepared or published for it.
    expect(rowsOf(await db.execute(sql`select 1 from seo_drafts where calendar_id = ${it1!.id}`))).toEqual([]);
    expect(it1!.brief.git_publish_rights).toBe(false);
    const [after] = await db.select().from(schema.post).where(sql`id = ${p.id}`);
    expect(after!.version).toBe(p.version);
    expect(after!.body).toBe(p.body);
    expect(after!.status).toBe("published");
    // A second run adds nothing.
    const again = await pushPostFile(AUTH, "blog", "live-post", mdx("live-post"), { createOnly: true });
    expect(again.calendar?.id).toBe(it1!.id);
    expect(await itemsOf(p.id)).toHaveLength(1);
  });

  it("is recorded by an ordinary push that leaves the live post alone", async () => {
    const p = await livePost("live-normal");
    const out = await pushPostFile(AUTH, "blog", "live-normal", mdx("live-normal", BODY.replace("quietly", "silently")));
    expect(out).toMatchObject({ action: "skipped", calendar: { state: "published" } });
    expect((await itemsOf(p.id)).map((i) => i.brief.source)).toEqual(["git"]);
    const [after] = await db.select().from(schema.post).where(sql`id = ${p.id}`);
    expect(after!.version).toBe(p.version);
    expect(kickoffs).toEqual([]);
  });

  it("keeps the post's publication time, so the overview and the Pipeline count no new publication (D-437)", async () => {
    const p = await livePost("live-dated");
    const out = await pushPostFile(AUTH, "blog", "live-dated", mdx("live-dated"), { createOnly: true });
    const [times] = rowsOf<{ item: boolean; event: boolean }>(
      await db.execute(sql`
        select c.pipeline_at = p.published_at as item,
          (select bool_and(e.at = p.published_at) from seo_calendar_events e where e.calendar_id = c.id and e.state = 'published') as event
        from seo_editorial_calendar c join post p on p.id = c.post_id where c.id = ${out.calendar!.id}`),
    );
    expect(times).toEqual({ item: true, event: true });
    const { automationOverview, pipelineRows } = await import("@/lib/editorial/overview");
    expect((await automationOverview(7, new Date(), db)).articlesPublished).toBe(0);
    expect((await pipelineRows(db)).map((r) => r.id)).not.toContain(out.calendar!.id);
  });

  it("is recorded by a live update from its file (--update-live, D-437)", async () => {
    const p = await livePost("live-updated");
    const out = await pushPostFile({ actor: ADMIN, canPublish: true }, "blog", "live-updated", mdx("live-updated", BODY.replace("quietly", "silently")), { updateLive: true });
    expect(out).toMatchObject({ action: "updated", status: "published", calendar: { state: "published" } });
    expect((await itemsOf(p.id)).map((i) => i.brief.git_recorded)).toEqual(["published_push"]);
    expect(kickoffs).toEqual([]);
  });

  it("migration 0140 moves items recorded on the old code to their publication time, and its rollback puts them back", async () => {
    const p = await livePost("live-migrated");
    const out = await pushPostFile(AUTH, "blog", "live-migrated", mdx("live-migrated"), { createOnly: true });
    const id = out.calendar!.id;
    // As D-373 first wrote them: the time of recording.
    await db.execute(sql`update seo_editorial_calendar set pipeline_at = '2026-12-16T05:38:56Z' where id = ${id}`);
    await db.execute(sql`update seo_calendar_events set at = '2026-12-16T05:38:56Z' where calendar_id = ${id} and state = 'published'`);
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { migrationsDir } = await import("@/db/migrate");
    const run = async (file: string) => {
      for (const stmt of fs.readFileSync(path.resolve(migrationsDir(), file), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean)) {
        if (!stmt.includes("schema_migrations")) await db.execute(sql.raw(stmt));
      }
    };
    const state = async () =>
      rowsOf<{ item: string; event: string }>(
        await db.execute(sql`
          select to_char(c.pipeline_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as item,
            (select to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') from seo_calendar_events e where e.calendar_id = c.id and e.state = 'published') as event
          from seo_editorial_calendar c where c.id = ${id}`),
      )[0];
    await run("0140_git_recorded_dates.sql");
    expect(await state()).toEqual({ item: "2026-03-02T09:30", event: "2026-03-02T09:30" });
    await run("0140_git_recorded_dates.sql"); // idempotent
    expect(await state()).toEqual({ item: "2026-03-02T09:30", event: "2026-03-02T09:30" });
    await run("../rollback/0140_git_recorded_dates.down.sql");
    expect(await state()).toEqual({ item: "2026-12-16T05:38", event: "2026-12-16T05:38" });
    void p;
  });

  it("retags the item a published article already has, and keeps where it came from", async () => {
    const p = await livePost("live-discovered");
    const id = await cal.createItemWithMeta({ title: "Discovered" }, { fingerprint: "disc:9", source: "discovery" }, db);
    await db.execute(sql`update seo_editorial_calendar set post_id = ${p.id}, status = 'published', pipeline_state = 'published' where id = ${id}`);
    const out = await pushPostFile(AUTH, "blog", "live-discovered", mdx("live-discovered"), { createOnly: true });
    expect(out.calendar?.id).toBe(id);
    const items = await itemsOf(p.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id, status: "published", brief: expect.objectContaining({ source: "git", git_recorded: "retagged", source_before: "discovery" }) });
    expect(kickoffs).toEqual([]);
  });

  it("leaves scheduled and archived posts out", async () => {
    for (const status of ["scheduled", "archived"] as const) {
      const p = await livePost(`live-${status}`, status);
      const out = await pushPostFile(AUTH, "blog", `live-${status}`, mdx(`live-${status}`), { createOnly: true });
      expect(out).toMatchObject({ action: "exists" });
      expect(out.calendar).toBeUndefined();
      expect(await itemsOf(p.id)).toEqual([]);
    }
    expect(kickoffs).toEqual([]);
  });
});

describe("a parked Git item (D-366)", () => {
  it("shows under Source = GitHub, waits through the tick with nothing started, and is prepared on Add images and check", async () => {
    const p = await plainDraft("parked-draft");
    const id = await git.parkGitItem(p, ADMIN, "content_sync", db);
    expect(id).toBeTruthy();
    const [it1] = await itemsOf(p.id);
    expect(it1).toMatchObject({ pipeline_state: "calendar_created", status: "in_review", pipeline_note: git.GIT_PARKED_NOTE, brief: expect.objectContaining({ source: "git", git_parked: "content_sync", git_publish_rights: false }) });
    expect(await gitRows()).toContain(p.id);
    // Still listed in Posts: it is not being prepared.
    expect((await posts.listPosts(ADMIN, { status: "draft" })).map((x) => x.id)).toContain(p.id);
    // A second park of the same file adds nothing.
    expect(await git.parkGitItem(p, ADMIN, "content_sync", db)).toBeNull();

    await pipeline.editorialTick();
    expect((await itemsOf(p.id))[0]!.pipeline_state).toBe("calendar_created");
    expect(kickoffs).toEqual([]);

    const r = await git.prepareParkedGitItem(id!, ADMIN, db);
    expect(r).toMatchObject({ calendarId: id, state: "article_drafted" });
    expect(kickoffs.map((k) => k.path)).toEqual(["/flows/add_images_to_draft_flow/kickoff"]);
    // Prepared, it is no longer parked: a second press is refused.
    await expect(git.prepareParkedGitItem(id!, ADMIN, db)).rejects.toMatchObject({ status: 409 });
  });

  it("is prepared when its file is pushed again with a change", async () => {
    const p = await plainDraft("parked-push");
    const id = await git.parkGitItem(p, ADMIN, "migration_0108", db);
    const out = await pushPostFile(AUTH, "blog", "parked-push", mdx("parked-push", BODY.replace("quietly", "silently")));
    expect(out).toMatchObject({ action: "updated", calendar: { id, state: "article_drafted" } });
    expect(kickoffs.map((k) => k.path)).toEqual(["/flows/add_images_to_draft_flow/kickoff"]);
    expect(await itemsOf(p.id)).toHaveLength(1);
  });

  it("refuses Add images and check for an item that is not a parked Git article", async () => {
    const id = await cal.createItemWithMeta({ title: "Manual idea" }, { source: "manual" }, db);
    await expect(git.prepareParkedGitItem(id!, ADMIN, db)).rejects.toMatchObject({ status: 409 });
    await expect(git.prepareParkedGitItem(crypto.randomUUID(), ADMIN, db)).rejects.toMatchObject({ status: 404 });
  });
});
