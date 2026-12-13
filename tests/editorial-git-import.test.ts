/**
 * Articles pushed from Git go through the editorial calendar before they are drafts (D-199, KAN-45).
 *
 * - REAL: PostgreSQL (PGlite), PUT /api/v1/posts/by-path's pushPostFile, the calendar, the editorial pipeline tick,
 *   the draft image planner, the quality gate, the Posts list.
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
const draftImages = await import("@/lib/editorial/draft-images");
const images = await import("@/lib/editorial/images");
const posts = await import("@/lib/posts");
const cal = await import("@/lib/seo-intel/calendar");
const { qualityGate } = await import("@/lib/editorial/quality/gate");
const { sectionsOf } = await import("@/lib/media-gen/plan");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const AUTH = { actor: ADMIN, canPublish: false };
let db: Db;
let kickoffs: { path: string; body: Record<string, unknown> }[] = [];
const env = { ...process.env };

const BODY = "Intro paragraph.\n\n## Why rotate\n\nCertificates expire, and a renewal that nobody watches fails quietly.\n\n## How cert-manager renews\n\ncert-manager renews a certificate before it expires and stores it in a Secret.\n";
const mdx = (slug: string, body = BODY, extra = "") =>
  `---\ntitle: Rotating cert-manager certificates without surprises\nslug: ${slug}\ndescription: A description that is comfortably longer than fifty characters for the schema.\nauthor: admin\ncategory: kubernetes\ncontentType: tutorial\nstatus: published\npublishedAt: 2026-10-27T18:00:00+05:30\n${extra}---\n${body}`;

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

const item = async (id: string) =>
  rowsOf<Record<string, unknown>>(
    await db.execute(sql`select fingerprint, status, pipeline_state, schedule_origin, post_id, owner_id, brief, validation_override_reason, validation_state from seo_editorial_calendar where id = ${id}`),
  )[0]!;

/** A media library image, as a cover or an inline image refers to it. */
async function mediaImage(filename: string, alt: string) {
  const [m] = await db.insert(schema.media).values({ filename, contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 800, width: 1600, height: 900, alt }).returning();
  return { id: m!.id, src: `/media/${m!.id}/${filename}` };
}

async function pushed(slug = "cert-manager-rotation", source = mdx(slug)) {
  const out = await pushPostFile(AUTH, "blog", slug, source);
  expect(out.action).toBe("created");
  expect(out.calendar).toBeDefined();
  const [d] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_drafts where calendar_id = ${out.calendar!.id} and kind = 'git_import'`));
  return { out, calendarId: out.calendar!.id, postId: out.id, draftId: d!.id };
}

describe("a new article pushed from Git", () => {
  it("enters the calendar with source git at Drafted, images pending, and its images flow starts", async () => {
    const { out, calendarId, postId, draftId } = await pushed();
    expect(out).toMatchObject({ status: "draft", calendar: { state: "article_drafted", admin: `/admin/calendar?phase=all#item-${calendarId}` } });
    expect(await item(calendarId)).toMatchObject({
      fingerprint: "git:blog/cert-manager-rotation",
      status: "in_review",
      pipeline_state: "article_drafted",
      // The author chose the topic, and only a person schedules it.
      schedule_origin: "person",
      validation_override_reason: git.GIT_VALIDATION_REASON,
      validation_state: "valid",
      post_id: postId,
      owner_id: "admin",
      brief: expect.objectContaining({ source: "git", collection: "blog", slug: "cert-manager-rotation" }),
    });
    expect((await cal.getItem(calendarId))?.source).toBe("git");
    // The images are recorded against a draft row no review queue shows.
    expect(rowsOf<{ status: string; article_id: string }>(await db.execute(sql`select status, article_id from seo_drafts where id = ${draftId}`))[0]).toEqual({ status: "superseded", article_id: postId });
    expect(kickoffs).toEqual([{ path: "/flows/add_images_to_draft_flow/kickoff", body: expect.objectContaining({ inputs: { calendar_id: calendarId, draft_id: draftId, article_id: postId } }) }]);
  });

  it("is not listed in Posts while it is being prepared, and is once it is ready for review", async () => {
    const { calendarId, postId } = await pushed();
    const ids = async () => (await posts.listPosts(ADMIN, { status: "draft" })).map((p) => p.id);
    expect(await ids()).not.toContain(postId);
    expect((await posts.postCounts()).draft ?? 0).toBe(0);
    expect(await git.preparingFromGitCount()).toBe(1);
    await pipeline.moveTo(calendarId, "ready_for_review", { actor: "test", db });
    expect(await ids()).toContain(postId);
    expect((await posts.postCounts()).draft).toBe(1);
    expect(await git.preparingFromGitCount()).toBe(0);
  });

  it("gets images only where it has none: the cover it brought is kept, one illustration is planned", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: null }, "admin");
    const hero = await mediaImage("hero.png", "A certificate");
    const cover = `featuredImage: { src: ${hero.src}, alt: A certificate, width: 1600, height: 900 }\n`;
    const { calendarId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", BODY, cover));
    const planned = await draftImages.planDraftImages(calendarId, { draftId });
    // The plan; whether the illustration's job starts depends on the image model (none is configured here).
    expect(planned.images.map((i) => [i.assetType, i.section?.heading ?? null, i.src])).toEqual([
      ["featured_image", null, hero.src],
      ["supporting_illustration", "How cert-manager renews", null],
    ]);
    expect(planned.images[0]!.status).toBe("inserted");
  });

  it("is always checked, even while the quality gate is off for the calendar's own drafts", async () => {
    const { calendarId } = await pushed();
    expect((await qualityGate({ calendarId })).required).toBe(true);
    const other = (await cal.createItemWithMeta({ title: "A topic added by hand" }, { source: "manual" }))!;
    expect((await qualityGate({ calendarId: other })).required).toBe(false);

    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: "/images/x.jpg", alt: "x", width: 1600, height: 900 })}::jsonb where id = (select post_id from seo_editorial_calendar where id = ${calendarId})`);
    await pipeline.moveTo(calendarId, "images_generated", { actor: "test", db });
    kickoffs = [];
    await pipeline.editorialTick();
    // The pipeline started a quality check run (the Visual Auditor and the Editorial Quality Reviewer in the agent).
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_quality_runs where calendar_id = ${calendarId}`))[0]!.n).toBe(1);
    expect(kickoffs.map((k) => k.path).sort()).toEqual(["/flows/editorial_quality_flow/kickoff", "/flows/visual_auditor_flow/kickoff"]);
    expect((await item(calendarId)).pipeline_state).toBe("images_generated");
  });

  it("is never scheduled by automation: a person's Schedule publishes it", async () => {
    const { calendarId } = await pushed();
    expect(pipeline.waitingNote({ policy: "auto" } as never, { schedule_origin: "person", target_date: "2027-01-01", brief: { source: "git" } })).toMatch(/A person controls this item's schedule/);
    expect((await item(calendarId)).schedule_origin).toBe("person");
  });
});

describe("the same article pushed again", () => {
  it("updates the same item, keeps the cover, puts back the images made for it and checks it again", async () => {
    const { calendarId, postId, draftId } = await pushed();
    // What the calendar made: a cover and an illustration at the end of "How cert-manager renews".
    const { id: mediaId, src } = await mediaImage("renewal.png", "A renewal timeline");
    const section = sectionsOf(BODY).find((s) => s.heading === "How cert-manager renews")!;
    await db.execute(sql`
      insert into seo_draft_images (calendar_id, post_id, draft_id, asset_type, placement, position, section, status, media_id, src, alt)
      values (${calendarId}, ${postId}, ${draftId}, 'supporting_illustration', 'inline', 1, ${JSON.stringify({ heading: section.heading, level: section.level, ordinal: section.ordinal, index: section.index })}::jsonb, 'inserted', ${mediaId}, ${src}, 'A renewal timeline')`);
    const coverImage = await mediaImage("cover.png", "Cover");
    const cover = { src: coverImage.src, alt: "Cover", width: 1600, height: 900 };
    await db.execute(sql`update post set featured_image = ${JSON.stringify(cover)}::jsonb, body = ${`${BODY}\n![A renewal timeline](${src})\n`} where id = ${postId}`);
    await pipeline.moveTo(calendarId, "ready_for_review", { actor: "test", db });

    // The author fixes a sentence and pushes again; the file has no cover and no image.
    const again = await pushPostFile(AUTH, "blog", "cert-manager-rotation", mdx("cert-manager-rotation", BODY.replace("fails quietly", "fails without a sound")));
    expect(again).toMatchObject({ action: "updated", id: postId, calendar: { id: calendarId, state: "article_drafted" } });
    const [p] = rowsOf<{ featured_image: unknown; body: string }>(await db.execute(sql`select featured_image, body from post where id = ${postId}`));
    expect(p!.featured_image).toEqual(cover);
    expect(p!.body).not.toContain(src);
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from seo_draft_images where draft_id = ${draftId}`))[0]!.status).toBe("generated");

    await draftImages.settleDraftImages(calendarId, { draftId });
    const [after] = rowsOf<{ body: string }>(await db.execute(sql`select body from post where id = ${postId}`));
    expect(after!.body).toContain("fails without a sound");
    expect(after!.body).toContain(`![A renewal timeline](${src})`);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar`))[0]!.n).toBe(1);
  });

  it("leaves a draft that was pushed before D-199 (no calendar item) a plain draft, as before", async () => {
    const created = await posts.createPost(ADMIN, { collection: "blog", slug: "older-draft", title: "An older draft pushed before the calendar path", description: "A description that is comfortably longer than fifty characters for the schema.", body: "Old.", category: "kubernetes", contentType: "tutorial", status: "draft" }, { incompleteDrafts: true });
    const out = await pushPostFile(AUTH, "blog", "older-draft", mdx("older-draft", "New body.\n"));
    expect(out).toMatchObject({ action: "updated", id: created.id });
    expect(out.calendar).toBeUndefined();
    expect((await posts.listPosts(ADMIN, { status: "draft" })).map((x) => x.id)).toContain(created.id);
  });
});
