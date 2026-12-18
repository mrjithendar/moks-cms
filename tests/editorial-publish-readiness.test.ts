import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import type { Reason, ReasonCode } from "@/lib/editorial/eligibility";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const eligibility = await import("@/lib/editorial/eligibility");
const publication = await import("@/lib/editorial/publication");
const pipeline = await import("@/lib/editorial/pipeline");
const cal = await import("@/lib/seo-intel/calendar");
const posts = await import("@/lib/posts");
const jobs = await import("@/lib/media-gen/jobs");
const stuck = await import("@/lib/editorial/stuck-alerts");
const overview = await import("@/lib/editorial/overview");
const { bulkSummary } = await import("@/lib/bulk-summary");
const { stallTimeout } = await import("@/lib/media-gen/capabilities");
const { scheduleItem } = await import("@/lib/seo-intel/calendar-schedule");
const { migrationsDir } = await import("@/db/migrate");

/**
 * D-192: a wait is not a failure (a person's Publish / Schedule that only waits for images, checks, the draft or its time
 * is recorded and carried out by the tick), the readiness checklist, the stalled media job watchdog, the one-off
 * re-checks of migration 0086, stuck-item alerts and research failures by cause.
 *
 * Mocked vs live: REAL PGlite Postgres with every migration, the real eligibility, posts, pipeline and publication code;
 * fetch (the SEO agent) is stubbed and answers 503 for publication attempts, so the web app publishes inline.
 */

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const API_KEY = { id: "admin", role: "admin" as const, label: "api:k3y9" };
const NOW = new Date("2027-06-15T04:30:00Z");

let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  Object.assign(process.env, { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_URL: "http://agent.test", SEO_AGENT_TOKEN: "test-token", SITE_URL: "https://jithendar.com" });
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname.startsWith("/editorial/publications/")) return new Response(JSON.stringify({ error: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

async function cover() {
  const [m] = await db
    .insert(schema.media)
    .values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Abstract cover" })
    .returning();
  return { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of a Kubernetes cluster", width: 1376, height: 768 };
}

/** A calendar item whose draft is written, has its cover and passed validation (content_validated). */
async function readyItem(title = "Debugging Kubernetes DNS timeouts in EKS clusters") {
  const id = (await cal.createItemWithMeta({ title, category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`
    update post set
      body = ${"## Why DNS times out\n\nCoreDNS answers slowly when ndots is high and search domains multiply every lookup.\n\n## Fix it\n\nLower ndots in the pod spec and verify with `kubectl exec`."},
      description = ${`${title}: what goes wrong, how to fix it and how to check that the fix holds.`},
      featured_image = ${JSON.stringify(await cover())}::jsonb
    where id = ${postId}`);
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  await publication.markTopicValidated(id, ADMIN, "Checked by the editor in the test.");
  await pipeline.editorialTick(NOW);
  return { id, postId };
}

/** An image job for the post that is still running (the illustration the owner waited for on 13 Dec). */
async function runningImage(postId: string, purpose = "illustration") {
  const [j] = await db.insert(schema.mediaGenerationJob).values({ kind: "image", userId: "admin", status: "running", purpose, prompt: "an illustration", postId, heartbeatAt: new Date() }).returning();
  return j!.id;
}
const finishJob = (id: string) => db.update(schema.mediaGenerationJob).set({ status: "completed", completedAt: new Date() }).where(eq(schema.mediaGenerationJob.id, id));
const post = async (id: string) => rowsOf<{ status: string; published_at: string | null }>(await db.execute(sql`select status, published_at from post where id = ${id}`))[0]!;
const request = async (id: string) =>
  rowsOf<{ publish_request_at: string | null; publish_request_mode: string | null; publish_request_by_label: string | null; publish_request_note: string | null }>(
    await db.execute(sql`select publish_request_at, publish_request_mode, publish_request_by_label, publish_request_note from seo_editorial_calendar where id = ${id}`),
  )[0]!;
const notes = async (id: string) => rowsOf<{ reason: string | null }>(await db.execute(sql`select reason from seo_lifecycle_events where calendar_id = ${id} order by id`)).map((r) => r.reason ?? "");

// --- 1. A wait is not a failure ----------------------------------------------------------------------------------------

describe("a person's Publish that only waits for what clears on its own (D-192)", () => {
  it("is queued, not failed: the post stays a draft, the request is recorded, and the tick publishes it once the image finishes", async () => {
    const { id, postId } = await readyItem();
    const job = await runningImage(postId);
    const saved = await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW);
    expect(saved.queued?.message).toBe("Will publish when the 1 image finishes.");
    expect(saved.status).toBe("draft");
    expect(await post(postId)).toMatchObject({ status: "draft" });
    expect(await request(id)).toMatchObject({ publish_request_mode: "publish_now", publish_request_by_label: "admin@example.com", publish_request_note: "Will publish when the 1 image finishes." });
    expect((await notes(id)).some((n) => n.includes("Publish requested by admin@example.com"))).toBe(true);

    // Still running: the tick keeps waiting, nothing is published.
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 0, waiting: 1, withdrawn: 0 });
    expect(await post(postId)).toMatchObject({ status: "draft" });

    // The image finishes: the next tick publishes it in the person's name, through publicationEligibility again.
    await finishJob(job);
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 1 });
    expect(await post(postId)).toMatchObject({ status: "published" });
    expect((await request(id)).publish_request_at).toBeNull();
    const [attempt] = rowsOf<{ status: string; requested_by: string }>(await db.execute(sql`select status, requested_by from seo_publications where calendar_id = ${id}`));
    expect(attempt).toMatchObject({ status: "published", requested_by: "admin@example.com" });
  });

  it("is carried out by one worker only: a request another worker holds is skipped, and two ticks at once publish once", async () => {
    const { id, postId } = await readyItem();
    const job = await runningImage(postId);
    await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW);
    await finishJob(job);

    // Another worker holds the request (the second pod of a rolling update): this tick leaves it alone.
    const key = `${publication.PUBLISH_REQUEST_CLAIM_PREFIX}${id}`;
    await db.execute(sql`insert into setting (key, value, updated_at) values (${key}, '{}'::jsonb, now())`);
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 0, withdrawn: 0, skipped: 1 });
    expect(await post(postId)).toMatchObject({ status: "draft" });
    expect((await request(id)).publish_request_at).not.toBeNull();

    // A holder that died is overtaken once its claim is stale; two ticks at the same moment publish it once.
    await db.execute(sql`update setting set updated_at = now() - interval '10 minutes' where key = ${key}`);
    const both = await Promise.all([publication.publishRequestsTick(NOW), publication.publishRequestsTick(NOW)]);
    expect(both.reduce((n, r) => n + r.done, 0)).toBe(1);
    expect(both.reduce((n, r) => n + r.withdrawn, 0)).toBe(0);
    expect(await post(postId)).toMatchObject({ status: "published" });
    expect((await request(id)).publish_request_at).toBeNull();
    const attempts = rowsOf<{ status: string }>(await db.execute(sql`select status from seo_publications where calendar_id = ${id}`));
    expect(attempts.map((a) => a.status)).toEqual(["published"]);
    // The claim is let go once the work is done.
    expect(rowsOf(await db.execute(sql`select 1 from setting where key = ${key}`))).toHaveLength(0);
  });

  it("a hold still fails with its message; so does a wait that needs someone (an API key is not an approval)", async () => {
    const { postId } = await readyItem();
    await runningImage(postId);
    // Not an approver: approval_missing is a wait a person must clear, so it is refused as before.
    await expect(posts.publishPost(API_KEY, postId, { publishedAt: NOW.toISOString() }, {}, NOW)).rejects.toMatchObject({ status: 409 });
    // A hold (the fact-check error) beside the running image: failed, with the reason.
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, kind, calendar_id, flags)
      select ${postId}, 'blog', 'superseded', 1, '{}'::jsonb, 'new_article', c.id, '[{"severity":"error","message":"wrong","code":"fact"}]'::jsonb from seo_editorial_calendar c where c.post_id = ${postId}`);
    const err = (await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW).catch((e: unknown) => e)) as { status: number; issues: string[] };
    expect(err).toMatchObject({ status: 409 });
    expect(err.issues.join(" ")).toContain("fact-check error");
  });

  it("a Schedule that waits is queued and scheduled for the person's time once the image finishes", async () => {
    const { id, postId } = await readyItem();
    const job = await runningImage(postId);
    const r = await scheduleItem(id, ADMIN, "2027-07-01", "11:00", NOW);
    expect(r).toMatchObject({ scheduled: false, queued: true, note: "Will be scheduled when the 1 image finishes." });
    expect(await request(id)).toMatchObject({ publish_request_mode: "schedule" });
    await finishJob(job);
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 1 });
    expect(await post(postId)).toMatchObject({ status: "scheduled" });
    expect(new Date((await post(postId)).published_at!).toISOString()).toBe("2027-07-01T05:30:00.000Z");
  });

  it("a reschedule that cannot move a scheduled post keeps the old date with the post (D-282)", async () => {
    const { id, postId } = await readyItem();
    expect(await scheduleItem(id, ADMIN, "2027-07-01", "11:00", NOW)).toMatchObject({ scheduled: true });
    const before = await post(postId);
    expect(before.status).toBe("scheduled");
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, kind, calendar_id, flags)
      values (${postId}, 'blog', 'superseded', 1, '{}'::jsonb, 'new_article', ${id}, '[{"severity":"error","message":"wrong","code":"fact"}]'::jsonb)`);
    const r = await scheduleItem(id, ADMIN, "2027-07-03", "09:30", NOW);
    expect(r.scheduled).toBe(false);
    expect(r.note).toContain("the post stays scheduled for its old time");
    expect(r.publishAt).toBe(new Date(before.published_at!).toISOString());
    expect(await post(postId)).toEqual(before);
    const [c] = rowsOf<{ target_date: string; target_time: string; schedule_note: string }>(await db.execute(sql`select target_date::text, target_time::text, schedule_note from seo_editorial_calendar where id = ${id}`));
    expect(c).toMatchObject({ target_date: "2027-07-01", target_time: "11:00:00" });
    expect(c!.schedule_note).toContain("The new date was not saved");
  });

  it("a request is withdrawn with the reason when a hold appears while it waits", async () => {
    const { id, postId } = await readyItem();
    await runningImage(postId);
    expect((await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW)).queued).toBeTruthy();
    await db.execute(sql`update post set featured_image = null where id = ${postId}`); // the cover went missing
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ withdrawn: 1 });
    expect((await request(id)).publish_request_at).toBeNull();
    expect(await post(postId)).toMatchObject({ status: "draft" });
    expect((await notes(id)).some((n) => n.includes("was withdrawn") && n.includes("no cover image"))).toBe(true);
  });

  it("Publish now on the Pipeline queues, and Withdraw drops the request", async () => {
    const { id, postId } = await readyItem();
    await runningImage(postId);
    const r = await publication.publishNow(id, ADMIN, { now: NOW });
    expect(r.queued?.message).toBe("Will publish when the 1 image finishes.");
    await publication.withdrawPublishRequest(id, ADMIN);
    expect((await request(id)).publish_request_at).toBeNull();
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 0, waiting: 0 });
  });

  it("the bulk summary counts done, queued and failed apart", () => {
    expect(bulkSummary(2, [], [])).toEqual({ ok: true, message: "2 updated." });
    expect(bulkSummary(1, ["NeptuneMemory: Will publish when the 1 image finishes."], [])).toEqual({ ok: true, message: "0 done, 1 queued (waiting). NeptuneMemory: Will publish when the 1 image finishes." });
    expect(bulkSummary(3, ["A: Will publish when the 1 image finishes."], ["B: The post has no cover image."])).toEqual({
      ok: false,
      error: "1 done, 1 queued (waiting), 1 failed.",
      issues: ["B: The post has no cover image.", "A: Will publish when the 1 image finishes."],
    });
  });
});

// --- 2. Readiness checklist ------------------------------------------------------------------------------------------------

describe("the readiness checklist (pure)", () => {
  const r = (code: ReasonCode, requirement: Reason["requirement"], kind: Reason["kind"], extra: Partial<Reason> = {}): Reason => ({ code, requirement, kind, message: `${code}.`, ...extra });

  it("shows the seven requirements ok / waiting / blocked and blocks only on a hold or refusal", () => {
    const waiting = eligibility.readinessChecklist({ reasons: [r("images_pending", 2, "wait", { count: 1 })] }, "publish_now");
    expect(waiting.rows.map((x) => x.state)).toEqual(["ok", "waiting", "ok", "ok", "ok", "ok", "ok"]);
    expect(waiting).toMatchObject({ blocked: false, queues: true, hint: null });
    const held = eligibility.readinessChecklist({ reasons: [r("images_pending", 2, "wait"), r("quality_failed", 3, "hold", { editable: true }), r("approval_missing", 5, "wait")] }, "publish_now");
    expect(held.rows.find((x) => x.requirement === 3)).toMatchObject({ label: "Quality checks", state: "blocked", reasons: ["quality_failed."] });
    expect(held).toMatchObject({ blocked: true, queues: false, hint: "quality_failed.", blockedForEditor: false });
    expect(eligibility.readinessChecklist({ reasons: [r("already_published", 7, "refuse")] }, "schedule")).toMatchObject({ blocked: true, blockedForEditor: true, mode: "schedule" });
    expect(eligibility.readinessChecklist({ reasons: [] }, "publish_now").rows.every((x) => x.state === "ok")).toBe(true);
  });

  it("says what a queued request waits for", () => {
    expect(eligibility.queuedMessage("publish_now", [r("images_pending", 2, "wait", { count: 2 }), r("quality_pending", 3, "wait")])).toBe("Will publish when the 2 images finish and the quality checks pass.");
    expect(eligibility.queuedMessage("schedule", [r("article_incomplete", 2, "wait")])).toBe("Will be scheduled when the draft is written.");
    expect(eligibility.onlySelfClearing([r("images_pending", 2, "wait"), r("approval_missing", 5, "wait")])).toBe(false);
    expect(eligibility.onlySelfClearing([])).toBe(false);
  });

  it("on a real item: waiting while an image runs, blocked by a missing cover, the person's press counting as the approval", async () => {
    const { id, postId } = await readyItem();
    await runningImage(postId);
    const waiting = eligibility.readinessChecklist(await eligibility.publicationEligibility(id, { mode: "publish_now", approver: ADMIN, now: NOW }), "publish_now");
    expect(waiting.rows.map((x) => x.state)).toEqual(["ok", "waiting", "ok", "ok", "ok", "ok", "ok"]);
    expect(waiting.blocked).toBe(false);
    await db.execute(sql`update post set featured_image = null where id = ${postId}`);
    const blocked = eligibility.readinessChecklist(await eligibility.publicationEligibility(id, { mode: "publish_now", approver: ADMIN, now: NOW }), "publish_now");
    expect(blocked).toMatchObject({ blocked: true, blockedForEditor: false }); // a save that adds a cover fixes it
    expect(blocked.hint).toContain("no cover image");
    // A cover job running: the missing cover is a wait (the job brings it), not a hold.
    await runningImage(postId, "featured");
    const coverWait = eligibility.readinessChecklist(await eligibility.publicationEligibility(id, { mode: "publish_now", approver: ADMIN, now: NOW }), "publish_now");
    expect(coverWait).toMatchObject({ blocked: false, queues: true });
  });
});

// --- 3. Stalled media jobs ---------------------------------------------------------------------------------------------

describe("the stall timeout (D-192)", () => {
  const HOUR = 3_600_000;
  const job = async (over: Partial<typeof schema.mediaGenerationJob.$inferInsert> = {}) =>
    (await db.insert(schema.mediaGenerationJob).values({ kind: "image", userId: "admin", status: "running", prompt: "p", runId: "run-1", dispatches: 1, ...over }).returning())[0]!;
  const row = async (id: string) => (await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, id)))[0]!;

  it("reads the owner's value within 5 minutes and 24 hours; empty is off", () => {
    expect(stallTimeout(undefined)).toBeNull();
    expect(stallTimeout("")).toBeNull();
    expect(stallTimeout("abc")).toBeNull();
    expect(stallTimeout("60000")).toBe(300_000);
    expect(stallTimeout(String(30 * 60_000))).toBe(1_800_000);
    expect(stallTimeout(String(48 * HOUR))).toBe(24 * HOUR);
  });

  it("starts a stalled job again once, then fails it as stalled; healthy jobs are left alone", async () => {
    const now = Date.now();
    const stalled = await job({ heartbeatAt: new Date(now - HOUR), updatedAt: new Date(now - HOUR) });
    const silent = await job({ status: "queued", heartbeatAt: null, updatedAt: new Date(now - HOUR), runId: null }); // no heartbeat: its last change counts
    const healthy = await job({ heartbeatAt: new Date(now - 60_000) });
    const video = await job({ kind: "video", heartbeatAt: new Date(now - 60_000) });
    const seen: string[] = [];
    const out = await jobs.mediaJobsWatchdog(now, { stallTimeoutMs: 30 * 60_000, dispatch: async (j) => void seen.push(j.id) });
    expect(out).toMatchObject({ restarted: 2, failed: 0 });
    expect(seen.sort()).toEqual([stalled.id, silent.id].sort());
    expect(await row(stalled.id)).toMatchObject({ status: "pending", errorCode: "stalled", runId: "superseded:run-1" });
    expect(await row(healthy.id)).toMatchObject({ status: "running", errorCode: null });
    expect(await row(video.id)).toMatchObject({ status: "running" });

    // It stalls again after its one retry: failed for good, with the code.
    await db.update(schema.mediaGenerationJob).set({ status: "running", heartbeatAt: new Date(now - HOUR) }).where(eq(schema.mediaGenerationJob.id, stalled.id));
    expect(await jobs.mediaJobsWatchdog(now, { stallTimeoutMs: 30 * 60_000, dispatch: async () => undefined })).toMatchObject({ failed: 1 });
    expect(await row(stalled.id)).toMatchObject({ status: "failed", errorCode: "stalled" });
    expect((await row(stalled.id)).errorMessage).toContain("No progress for 30 minutes, again");
  });

  it("off (unset): the fixed rule applies as before and a silent job without a heartbeat is not touched", async () => {
    const now = Date.now();
    const silent = await job({ status: "queued", heartbeatAt: null, updatedAt: new Date(now - HOUR), runId: null });
    expect(await jobs.mediaJobsWatchdog(now, { stallTimeoutMs: null, dispatch: async () => undefined })).toMatchObject({ restarted: 0, failed: 0 });
    expect(await row(silent.id)).toMatchObject({ status: "queued", errorCode: null });
  });

  it("the calendar follows a cover job the watchdog failed: Image failed", async () => {
    const id = (await cal.createItemWithMeta({ title: "Kubernetes DNS timeouts in EKS clusters explained", category: "kubernetes", targetDate: "2027-07-01" }, { source: "manual", brief: { images: [] } }))!;
    const { postId } = await cal.createDraftFromItem(id, ADMIN);
    await db.execute(sql`update post set body = ${"## A\n\nWritten text about DNS.\n\n## B\n\nMore written text."} where id = ${postId}`);
    await pipeline.moveTo(id, "article_drafted", { actor: "test" });
    const now = Date.now();
    await job({ purpose: "featured", postId, errorCode: "stalled", heartbeatAt: new Date(now - HOUR) });
    expect(await jobs.mediaJobsWatchdog(now, { stallTimeoutMs: 30 * 60_000, dispatch: async () => undefined })).toMatchObject({ failed: 1 });
    await pipeline.editorialTick(new Date(now));
    const [c] = rowsOf<{ pipeline_state: string; pipeline_note: string }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`));
    expect(c).toMatchObject({ pipeline_state: "image_generation_failed" });
    expect(c!.pipeline_note).toContain("No progress for 30 minutes");
  });
});

// --- 4. The one-off re-checks of migration 0086 ------------------------------------------------------------------------

describe("migration 0086's re-checks", () => {
  const recheck = async () => {
    const file = fs.readFileSync(path.join(migrationsDir(), "0086_publish_requests.sql"), "utf8");
    // The column statements already ran with every migration; the two re-checks are the WITH statements.
    for (const statement of file.split("--> statement-breakpoint").map((s) => s.trim()).filter((s) => /^WITH /m.test(s.replace(/^--.*$/gm, "").trim()))) await db.execute(sql.raw(statement));
  };
  const add = async (state: string, note: string, opts: { post?: "outline" | "written" | null; date?: string | null } = {}) => {
    const id = (await cal.createItemWithMeta({ title: `Item ${crypto.randomUUID()}`, category: "kubernetes", targetDate: opts.date === undefined ? "2027-07-01" : (opts.date ?? undefined) }, { source: "manual", brief: {} }))!;
    if (opts.post !== null) {
      const { postId } = await cal.createDraftFromItem(id, ADMIN);
      if (opts.post === "written") await db.execute(sql`update post set body = '## Written\n\nText.' where id = ${postId}`);
    }
    if (opts.date === null) await db.execute(sql`update seo_editorial_calendar set target_date = null where id = ${id}`);
    await db.execute(sql`update seo_editorial_calendar set pipeline_state = ${state}, pipeline_note = ${note} where id = ${id}`);
    return id;
  };
  const state = async (id: string) => rowsOf<{ pipeline_state: string; deferred: boolean | null }>(await db.execute(sql`select pipeline_state, (brief ->> 'writingDeferred')::boolean as deferred from seo_editorial_calendar where id = ${id}`))[0]!;
  const history = async (id: string) => rowsOf<{ state: string; actor: string; note: string }>(await db.execute(sql`select state, actor, note from seo_calendar_events where calendar_id = ${id} and actor = 'editorial-automation' and detail ? 'recheck'`));

  it("moves only the exact causes, records them in the history, and changes nothing the second time", async () => {
    const PUB = "sources.0.publisher: Too small: expected string to have >=1 characters";
    const publisherOnly = await add("validation_failed", `${PUB} · sources.1.publisher: Too small: expected string to have >=1 characters`, { post: "written" });
    const wrapped = await add("validation_failed", `Not scheduled: This calendar post cannot be scheduled yet. · ${PUB}`, { post: "written" });
    const mixed = await add("validation_failed", `${PUB} · The post has no cover image.`, { post: "written" });
    const titleOnly = await add("validation_failed", "sources.0.title: Too small: expected string to have >=1 characters", { post: "written" });
    const TRUNC = "The research did not finish: researcher truncated: output cut off at max_tokens=8192 (the researcher output limit is 8192 tokens: raise it in Editorial calendar → Settings → Research checks)";
    const truncated = await add("research_failed", TRUNC, { post: "outline" });
    const truncatedGen = await add("generation_failed", TRUNC, { post: null });
    const truncatedWritten = await add("generation_failed", TRUNC, { post: "written" }); // a written post: the tick would not pick it up
    const truncatedNoDate = await add("research_failed", TRUNC, { post: "outline", date: null });
    const insufficient = await add("research_failed", "Research insufficient: 1 independent source(s) behind the verified claims; your minimum is 3.", { post: "outline" });

    await recheck();
    expect(await state(publisherOnly)).toMatchObject({ pipeline_state: "images_generated" });
    expect(await state(wrapped)).toMatchObject({ pipeline_state: "images_generated" });
    expect(await state(mixed)).toMatchObject({ pipeline_state: "validation_failed" });
    expect(await state(titleOnly)).toMatchObject({ pipeline_state: "validation_failed" });
    expect(await state(truncated)).toMatchObject({ pipeline_state: "calendar_created", deferred: true });
    expect(await state(truncatedGen)).toMatchObject({ pipeline_state: "calendar_created", deferred: true });
    expect(await state(truncatedWritten)).toMatchObject({ pipeline_state: "generation_failed" });
    expect(await state(truncatedNoDate)).toMatchObject({ pipeline_state: "research_failed" });
    expect(await state(insufficient)).toMatchObject({ pipeline_state: "research_failed" });
    expect(await history(publisherOnly)).toEqual([expect.objectContaining({ state: "images_generated", note: expect.stringContaining("D-188") })]);
    expect(await history(truncated)).toEqual([expect.objectContaining({ state: "calendar_created", note: expect.stringContaining("D-189") })]);
    expect(await history(mixed)).toEqual([]);

    await recheck();
    expect((await history(publisherOnly)).length).toBe(1);
    expect((await history(truncated)).length).toBe(1);
  });
});

// --- 5. Stuck items ------------------------------------------------------------------------------------------------------

describe("stuck-item alerts", () => {
  const add = async (state: string, hoursAgo: number, note: string | null = null) => {
    const id = (await cal.createItemWithMeta({ title: `Stuck ${state} ${crypto.randomUUID()}`, category: "kubernetes", targetDate: "2027-07-01" }, { source: "manual", brief: {} }))!;
    await db.execute(sql`update seo_editorial_calendar set pipeline_state = ${state}, pipeline_note = ${note}, pipeline_at = ${new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString()} where id = ${id}`);
    return id;
  };

  /** As if the next worker round had come (the round is claimed for 25 seconds). */
  const nextStuckRound = () => db.execute(sql`update setting set updated_at = now() - interval '1 minute' where key = 'editorial_stuck_alerts_sent'`);

  it("is off by default: nothing is listed or emailed", async () => {
    await add("research_failed", 100, "Research insufficient: 1 independent source(s).");
    expect(await stuck.getStuckSettings()).toEqual({ afterHours: null, email: false, failedEmail: true });
    expect(await stuck.stuckItems(await stuck.getStuckSettings(), NOW)).toEqual([]);
    const sent: string[] = [];
    expect(await stuck.stuckAlertTick(NOW, { send: async (s) => (sent.push(s), true) })).toEqual({ sent: 0 });
    expect(sent).toEqual([]);
    expect((await overview.automationOverview(7, NOW)).stuckItems).toBeNull();
  });

  it("lists failed and waiting items past the threshold with the reason and a link, and emails each once when opted in", async () => {
    const failed = await add("research_failed", 30, "Research insufficient: 1 independent source(s).");
    const waiting = await add("article_drafted", 26, "Waiting for 1 image job.");
    await add("article_drafted", 2); // not yet
    await add("calendar_created", 100); // not a waiting step
    await stuck.saveStuckSettings({ afterHours: 24 }, "admin");
    const items = await stuck.stuckItems(await stuck.getStuckSettings(), NOW);
    expect(items.map((i) => i.id)).toEqual([failed, waiting]);
    expect(items[0]).toMatchObject({ kind: "failed", step: "Research failed", hours: 30, reason: "Research insufficient: 1 independent source(s).", href: `/admin/calendar?open=c:${failed}` });
    expect(items[1]).toMatchObject({ kind: "waiting", step: "Drafted, images pending" });
    expect((await overview.automationOverview(7, NOW)).stuckItems).toBe(2);

    const sent: string[] = [];
    const send = async (subject: string, text: string) => (sent.push(`${subject}\n${text}`), true);
    expect(await stuck.stuckAlertTick(NOW, { send })).toEqual({ sent: 0 }); // email not opted in
    await stuck.saveStuckSettings({ email: true }, "admin");
    expect(await stuck.stuckAlertTick(NOW, { send })).toEqual({ sent: 2 });
    expect(sent[0]).toContain("2 stuck items");
    await nextStuckRound();
    expect(await stuck.stuckAlertTick(NOW, { send })).toEqual({ sent: 0 }); // once per item
  });

  it("checks once per round across replicas, and a failed email is sent on a later round (Phase 02, G-RUN-6)", async () => {
    await add("research_failed", 30, "Research insufficient: 1 independent source(s).");
    await stuck.saveStuckSettings({ afterHours: 24, email: true }, "admin");
    const sent: string[] = [];
    expect(await stuck.stuckAlertTick(NOW, { send: async () => false })).toEqual({ sent: 0 });
    // A second worker pod in the same round does nothing, so the alert is never sent twice.
    expect(await stuck.stuckAlertTick(NOW, { send: async (s) => (sent.push(s), true) })).toEqual({ sent: 0 });
    expect(sent).toEqual([]);
    await nextStuckRound();
    expect(await stuck.stuckAlertTick(NOW, { send: async (s) => (sent.push(s), true) })).toEqual({ sent: 1 });
  });

  /** As if the next worker round had come, for the failure notice's own row. */
  const nextFailedRound = () => db.execute(sql`update setting set updated_at = now() - interval '1 minute' where key = 'editorial_failed_alerts_sent'`);

  it("emails once as soon as an item fails, without the stuck threshold, and not for failures from before it started (Phase 02, G-OBS-3)", async () => {
    const old = await add("research_failed", 5, "Research insufficient: 1 independent source(s).");
    const sent: string[] = [];
    const send = async (subject: string, text: string) => (sent.push(`${subject}\n${text}`), true);
    // First round: records the time only, so the failure from before is not emailed.
    expect(await stuck.failedAlertTick(NOW, { send })).toEqual({ sent: 0 });
    const fresh = await add("generation_failed", -0.01, "Drafting failed: PoolTimeout");
    await add("article_drafted", -0.01); // not a failed step
    await nextFailedRound();
    const later = new Date(NOW.getTime() + 60_000);
    expect(await stuck.failedAlertTick(later, { send })).toEqual({ sent: 1 });
    expect(sent[0]).toContain("1 failed item");
    expect(sent[0]).toContain("Drafting failed: PoolTimeout");
    expect(sent[0]).toContain(`/admin/calendar?open=c:${fresh}`);
    expect(sent[0]).not.toContain(old);
    await nextFailedRound();
    expect(await stuck.failedAlertTick(new Date(later.getTime() + 60_000), { send })).toEqual({ sent: 0 }); // once per failure
  });

  it("tries a failed email again, sends once across replicas, and stays quiet when turned off (Phase 02, G-OBS-3)", async () => {
    expect(await stuck.failedAlertTick(NOW, { send: async () => true })).toEqual({ sent: 0 }); // first round
    await add("publish_failed", -0.01, "Publishing failed 5 times: timeout");
    await nextFailedRound();
    const t1 = new Date(NOW.getTime() + 60_000);
    expect(await stuck.failedAlertTick(t1, { send: async () => false })).toEqual({ sent: 0 });
    const sent: string[] = [];
    // Another worker pod in the same round does nothing.
    expect(await stuck.failedAlertTick(t1, { send: async (s) => (sent.push(s), true) })).toEqual({ sent: 0 });
    await nextFailedRound();
    expect(await stuck.failedAlertTick(new Date(t1.getTime() + 60_000), { send: async (s) => (sent.push(s), true) })).toEqual({ sent: 1 });
    await stuck.saveStuckSettings({ failedEmail: false }, "admin");
    await add("validation_failed", -0.03);
    await nextFailedRound();
    expect(await stuck.failedAlertTick(new Date(t1.getTime() + 120_000), { send: async (s) => (sent.push(s), true) })).toEqual({ sent: 0 });
    expect(sent).toHaveLength(1);
  });

  it("refuses a threshold outside 1–720 hours", async () => {
    await expect(stuck.saveStuckSettings({ afterHours: 0 }, "admin")).rejects.toMatchObject({ status: 400 });
    await expect(stuck.saveStuckSettings({ afterHours: 721 }, "admin")).rejects.toMatchObject({ status: 400 });
  });
});

// --- 6. Research failures by cause ------------------------------------------------------------------------------------------

describe("research failures by cause", () => {
  it("classifies the notes", () => {
    expect(overview.researchFailureCause("Research insufficient: 1 independent source(s) behind the verified claims; your minimum is 3. Found through web search but not official, so not counted: example.com.")).toBe("insufficient");
    expect(overview.researchFailureCause("The research did not finish: researcher truncated: output cut off at max_tokens=8192")).toBe("truncated");
    expect(overview.researchFailureCause("Research insufficient: the latest research brief is failed; nothing was written.")).toBe("other");
    expect(overview.researchFailureCause(null)).toBe("other");
  });

  it("counts the last 7 days in the automation overview", async () => {
    const id = (await cal.createItemWithMeta({ title: "Counting research failures", category: "kubernetes" }, { source: "manual", brief: {} }))!;
    const event = (state: string, note: string, daysAgo: number) =>
      db.execute(sql`insert into seo_calendar_events (calendar_id, state, from_state, note, actor, at) values (${id}, ${state}, 'article_research', ${note}, 'test', ${new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString()})`);
    await event("research_failed", "Research insufficient: 1 independent source(s) behind the verified claims; your minimum is 3.", 1);
    await event("research_failed", "Research insufficient: 2 independent source(s) behind the verified claims; your minimum is 3.", 6);
    await event("research_failed", "The research did not finish: researcher truncated: output cut off at max_tokens=8192", 2);
    await event("generation_failed", "The research did not finish: researcher truncated: output cut off at max_tokens=8192", 3);
    await event("research_failed", "Research insufficient: the latest research brief is missing; nothing was written.", 1);
    await event("generation_failed", "The SEO agent could not write the draft.", 1); // not a research failure
    await event("research_failed", "Research insufficient: 0 independent source(s).", 9); // older than 7 days
    expect((await overview.automationOverview(30, NOW)).researchFailures).toEqual({ insufficient: 2, truncated: 2, other: 1, days: 7 });
  });
});
