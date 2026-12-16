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

const { findSlot, conflictAt } = await import("@/lib/editorial/slots");
const { zonedToUtc, zonedParts, zonedWeekStart } = await import("@/lib/editorial/zoned");
const pipeline = await import("@/lib/editorial/pipeline");
const settingsLib = await import("@/lib/editorial/settings");
const cal = await import("@/lib/seo-intel/calendar");
const sched = await import("@/lib/seo-intel/calendar-schedule");
const orch = await import("@/lib/seo-agent/orchestrate");
const posts = await import("@/lib/posts");
const newsCb = await import("@/lib/news/callbacks");
const publication = await import("@/lib/editorial/publication");

const IST = "Asia/Kolkata";
const at = (iso: string) => new Date(iso);
const rules = (over: Partial<import("@/lib/editorial/slots").SlotRules> = {}) => ({ tz: IST, perDay: null, perWeek: null, minGapMinutes: null, times: [], ...over });

describe("time zones", () => {
  it("converts wall-clock time in a zone to UTC and back, with and without daylight saving", () => {
    expect(zonedToUtc("2027-07-01", "11:00", IST).toISOString()).toBe("2027-07-01T05:30:00.000Z");
    expect(zonedParts(at("2027-07-01T05:30:00Z"), IST)).toMatchObject({ date: "2027-07-01", time: "11:00", isoWeekday: 4 });
    expect(zonedToUtc("2027-01-15", "09:00", "America/New_York").toISOString()).toBe("2027-01-15T14:00:00.000Z");
    expect(zonedToUtc("2027-07-15", "09:00", "America/New_York").toISOString()).toBe("2027-07-15T13:00:00.000Z");
    expect(zonedWeekStart(at("2027-07-04T20:00:00Z"), IST)).toBe("2027-07-05"); // Sunday 20:00 UTC is Monday in India
  });
});

describe("publication slots (pure)", () => {
  it("returns the earliest time when no limit is set", () => {
    expect(findSlot(at("2027-07-01T05:30:00Z"), [at("2027-07-01T05:30:00Z")], rules())?.toISOString()).toBe("2027-07-01T05:30:00.000Z");
  });

  it("keeps the per-day limit in the local day and moves to the next day at the same time", () => {
    const taken = [at("2027-07-01T03:00:00Z"), at("2027-07-01T04:00:00Z")];
    expect(conflictAt(at("2027-07-01T05:30:00Z"), taken, rules({ perDay: 2 }))).toBe("day");
    expect(findSlot(at("2027-07-01T05:30:00Z"), taken, rules({ perDay: 2 }))?.toISOString()).toBe("2027-07-02T05:30:00.000Z");
  });

  it("keeps the minimum gap and the publishing times", () => {
    expect(findSlot(at("2027-07-01T05:30:00Z"), [at("2027-07-01T05:00:00Z")], rules({ minGapMinutes: 60 }))?.toISOString()).toBe("2027-07-01T06:00:00.000Z");
    // Publishing times 09:00 and 17:00 IST; 09:00 is past, so 17:00 (11:30 UTC).
    expect(findSlot(at("2027-07-01T05:30:00Z"), [], rules({ times: ["17:00", "09:00"] }))?.toISOString()).toBe("2027-07-01T11:30:00.000Z");
    // 17:00 taken under a per-day limit of 1 → next day 09:00 IST.
    expect(findSlot(at("2027-07-01T05:30:00Z"), [at("2027-07-01T11:30:00Z")], rules({ times: ["09:00", "17:00"], perDay: 1 }))?.toISOString()).toBe("2027-07-02T03:30:00.000Z");
  });

  it("keeps the per-week limit (Monday to Sunday) and gives up past the horizon", () => {
    const week = ["2027-07-05", "2027-07-06", "2027-07-07"].map((d) => zonedToUtc(d, "10:00", IST)); // Mon-Wed
    expect(findSlot(zonedToUtc("2027-07-08", "10:00", IST), week, rules({ perWeek: 3 }))?.toISOString()).toBe(zonedToUtc("2027-07-12", "10:00", IST).toISOString());
    expect(findSlot(at("2027-07-01T05:30:00Z"), [at("2027-07-01T05:30:00Z")], rules({ perDay: 1 }), 0)).toBeNull();
  });
});

describe("Improve feedback stays within content_research_agent_flow's limit", () => {
  it("keeps the instruction and the new request, and fits earlier comments newest first", () => {
    const long = "x".repeat(1700);
    const out = orch.improveFeedback("Add a troubleshooting section", [long, "Keep the intro short", "Use kubectl examples"]);
    expect(out.length).toBeLessThanOrEqual(orch.FEEDBACK_MAX);
    expect(out).toContain(orch.IMPROVE_FEEDBACK);
    expect(out).toContain("Add a troubleshooting section");
    expect(out).toContain("Use kubectl examples");
    expect(out).not.toContain(long);
    expect(orch.improveFeedback("y".repeat(1500), Array(5).fill("z".repeat(1500))).length).toBeLessThanOrEqual(orch.FEEDBACK_MAX);
  });
});

// --- database ------------------------------------------------------------------------------------------------------

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
let db: Db;
const env = { ...process.env };
let agentCalls: { path: string; body: Record<string, unknown> }[] = [];
let kickoffStatus = 202;
/** D-181: whether the agent takes calendar publication attempts (publish_flow); otherwise the web app publishes them. */
let agentTakesPublications = false;

beforeEach(async () => {
  db = await freshDb();
  agentCalls = [];
  kickoffStatus = 202;
  agentTakesPublications = false;
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    agentCalls.push({ path: u.pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    if (kickoffStatus !== 202 || (u.pathname.startsWith("/editorial/publications/") && !agentTakesPublications)) return new Response(JSON.stringify({ error: "agent down" }), { status: kickoffStatus !== 202 ? kickoffStatus : 503, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

async function cover(): Promise<{ src: string; alt: string; width: number; height: number }> {
  const [m] = await db
    .insert(schema.media)
    .values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Abstract cover" })
    .returning();
  return { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of a Kubernetes cluster", width: 1376, height: 768 };
}

/**
 * A calendar item whose draft the crew has written into its post (with a cover unless `withCover` is false). Its topic
 * counts as validated (a person's override with a reason, D-181) unless `validated` is false.
 */
async function draftedItem(opts: { title?: string; date?: string; time?: string; brief?: Record<string, unknown>; withCover?: boolean; validated?: boolean } = {}) {
  const title = opts.title ?? "Debugging Kubernetes DNS timeouts in EKS clusters";
  const id = (await cal.createItemWithMeta({ title, category: "kubernetes", ...(opts.date ? { targetDate: opts.date } : {}), ...(opts.time ? { targetTime: opts.time } : {}) }, { source: "manual", brief: opts.brief ?? {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  const image = opts.withCover === false ? null : await cover();
  await db.execute(sql`
    update post set
      body = ${"## Why DNS times out\n\nCoreDNS answers slowly when ndots is high and search domains multiply every lookup.\n\n## Fix it\n\nLower ndots in the pod spec and verify with `kubectl exec`."},
      description = ${`${title}: what goes wrong, how to fix it and how to check that the fix holds.`},
      featured_image = ${image ? JSON.stringify(image) : null}::jsonb
    where id = ${postId}`);
  // Each item's description is its own (from its title): two live posts may not share one (lib/post-duplicates.ts).
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  if (opts.validated !== false) await publication.markTopicValidated(id, ADMIN, "Checked by the editor in the test.");
  return { id, postId };
}

const state = async (id: string) => rowsOf<{ pipeline_state: string; pipeline_note: string | null; schedule_origin: string | null; target_date: string | null; target_time: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note, schedule_origin, target_date::text, target_time::text from seo_editorial_calendar where id = ${id}`))[0]!;
const post = async (id: string) => rowsOf<{ status: string; published_at: string | null }>(await db.execute(sql`select status, published_at from post where id = ${id}`))[0]!;
const setPolicy = (over: Record<string, unknown>) => settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, ...over }, { id: "admin", label: "admin@example.com" });
const NOW = at("2027-06-15T04:30:00Z");

describe("editorial settings", () => {
  it("start with no policy and no limits, and refuse invalid values with readable issues", async () => {
    expect(await settingsLib.getEditorialSettings()).toEqual(settingsLib.DEFAULT_EDITORIAL_SETTINGS);
    await expect(setPolicy({ times: ["25:00"] })).rejects.toMatchObject({ status: 400, issues: [expect.stringContaining("times.0")] });
    await expect(setPolicy({ policy: "publish-everything" })).rejects.toMatchObject({ status: 400 });
    const { after } = await setPolicy({ policy: "auto", times: ["17:00", "09:00", "09:00"], limits: { perDay: 2, perWeek: null, minGapMinutes: null } });
    expect(after).toMatchObject({ policy: "auto", times: ["09:00", "17:00"], limits: { perDay: 2 } });
  });

  it("record who paused and when, and clear it on resume", async () => {
    const { after } = await settingsLib.setPaused(true, "Bad news cycle", { id: "admin", label: "admin@example.com" }, NOW);
    expect(after).toMatchObject({ paused: true, pauseReason: "Bad news cycle", pausedBy: "admin@example.com", pausedAt: NOW.toISOString() });
    const resumed = await settingsLib.setPaused(false, "", { id: "admin", label: "admin@example.com" });
    expect(resumed.after).toMatchObject({ paused: false, pauseReason: "", pausedAt: null, pausedBy: null });
  });

  it("keeps both changes when a pause and a settings save land at the same moment (G-CFG-8)", async () => {
    const admin = { id: "admin", label: "admin@example.com" };
    // Both start before either writes: without the lock the later write dropped the other's change.
    await Promise.all([
      settingsLib.setPaused(true, "Bad news cycle", admin, NOW),
      settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, limits: { perDay: 3, perWeek: null, minGapMinutes: null } }, admin, NOW),
      settingsLib.setPaused(true, "Bad news cycle", admin, NOW),
    ]);
    const saved = await settingsLib.getEditorialSettings();
    expect(saved.limits.perDay).toBe(3);
    expect(saved.paused).toBe(true);
    expect(saved.pausedBy).toBe("admin@example.com");
  });
});

describe("editorial pipeline", () => {
  it("with no policy chosen, validates a drafted item with its cover and schedules nothing", async () => {
    const { id, postId } = await draftedItem({ date: "2027-07-01", time: "11:00" });
    await pipeline.editorialTick(NOW);
    const s = await state(id);
    expect(s.pipeline_state).toBe("content_validated");
    expect(s.pipeline_note).toMatch(/No publishing policy is chosen/);
    expect((await post(postId)).status).toBe("draft");
    const events = await pipeline.listEvents(id);
    expect(events.map((e) => e.state)).toEqual(["content_validated", "images_generated", "article_drafted", "calendar_created"]);
  });

  it("an automated step that finishes late never moves a cancelled or published item back (D-340)", async () => {
    const { id } = await draftedItem();
    await pipeline.moveTo(id, "cancelled", { actor: "test", note: "Cancelled by a person." });
    // A late draft hand-off or image/validation step only moves items that are still open.
    expect(await pipeline.moveTo(id, "article_drafted", { actor: "seo-agent", from: pipeline.OPEN_STATES })).toBe(false);
    await pipeline.editorialTick(NOW);
    expect((await state(id)).pipeline_state).toBe("cancelled");
    expect(pipeline.OPEN_STATES).not.toContain("published");
    expect(pipeline.OPEN_STATES).not.toContain("cancelled");
    expect(pipeline.OPEN_STATES).toContain("scheduled");
  });

  it("a state move and its history row commit together (Phase 02, G-RUN-4)", async () => {
    const { id } = await draftedItem();
    const before = (await state(id)).pipeline_state;
    const history = (await pipeline.listEvents(id)).length;
    // The history insert fails: the move must not stay without it.
    await db.execute(sql`create function refuse_event() returns trigger language plpgsql as $$ begin raise exception 'history refused'; end $$`);
    await db.execute(sql`create trigger refuse_event before insert on seo_calendar_events for each row execute function refuse_event()`);
    await expect(pipeline.moveTo(id, "validation_failed", { actor: "test", note: "x" })).rejects.toThrow();
    expect((await state(id)).pipeline_state).toBe(before);
    await db.execute(sql`drop trigger refuse_event on seo_calendar_events`);
    expect(await pipeline.moveTo(id, "validation_failed", { actor: "test", note: "x" })).toBe(true);
    expect((await pipeline.listEvents(id)).length).toBe(history + 1);
  });

  it("a lifecycle field change and its event row commit together (Phase 02, G-RUN-4)", async () => {
    const { id } = await draftedItem();
    const lifecycle = await import("@/lib/editorial/lifecycle");
    const fields = async () => rowsOf<{ draft_state: string }>(await db.execute(sql`select draft_state from seo_editorial_calendar where id = ${id}`))[0]!.draft_state;
    // Put a field out of step with what happened, then refuse its event row: the field must keep its old value.
    await db.execute(sql`update seo_editorial_calendar set draft_state = 'not_started' where id = ${id}`);
    await db.execute(sql`create function refuse_lc() returns trigger language plpgsql as $$ begin raise exception 'event refused'; end $$`);
    await db.execute(sql`create trigger refuse_lc before insert on seo_lifecycle_events for each row execute function refuse_lc()`);
    expect(await lifecycle.syncLifecycle([id], { actor: "test", db })).toEqual([]);
    expect(await fields()).toBe("not_started");
    await db.execute(sql`drop trigger refuse_lc on seo_lifecycle_events`);
    const changes = await lifecycle.syncLifecycle([id], { actor: "test", db });
    expect(changes.some((c) => c.field === "draft")).toBe(true);
    expect(await fields()).not.toBe("not_started");
  });

  it("takes the schedule back when the item is cancelled while the automation schedules it (Phase 02, G-RUN-4)", async () => {
    await setPolicy({ policy: "auto", requireApproval: false });
    const { id, postId } = await draftedItem({ date: "2027-07-01", time: "11:00" });
    // A person cancels the item at the moment the post is scheduled (between the post's save and the item's move).
    await db.execute(sql`create function cancel_item() returns trigger language plpgsql as $$ begin
      update seo_editorial_calendar set pipeline_state = 'cancelled' where post_id = new.id; return new; end $$`);
    await db.execute(sql`create trigger cancel_item after update on post for each row when (new.status = 'scheduled' and old.status <> 'scheduled') execute function cancel_item()`);
    await pipeline.editorialTick(NOW);
    expect((await state(id)).pipeline_state).toBe("cancelled");
    expect((await post(postId)).status).toBe("draft");
    expect((await state(id)).schedule_origin).toBeNull();
    const [undone] = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action = 'seo.calendar.auto_schedule_undone' and target = ${id}`));
    expect(undone).toBeTruthy();
  });

  it("waits for running image jobs, and reports a failed cover", async () => {
    const { id, postId } = await draftedItem({ date: "2027-07-01", time: "11:00", withCover: false });
    await db.execute(sql`insert into media_generation_job (kind, status, purpose, title, prompt, post_id, request, brief) values ('image', 'running', 'featured', 'Cover', 'x', ${postId}, '{}'::jsonb, '{}'::jsonb)`);
    await pipeline.editorialTick(NOW);
    expect(await state(id)).toMatchObject({ pipeline_state: "article_drafted", pipeline_note: "Waiting for 1 image job." });
    await db.execute(sql`update media_generation_job set status = 'failed', error_message = 'The image model refused the prompt.' where post_id = ${postId}`);
    await pipeline.editorialTick(NOW);
    expect(await state(id)).toMatchObject({ pipeline_state: "image_generation_failed" });
    expect((await state(id)).pipeline_note).toContain("refused the prompt");
    // A person sets a cover by hand: the item moves on.
    await db.execute(sql`update post set featured_image = ${JSON.stringify(await cover())}::jsonb, saved_at = now() where id = ${postId}`);
    await pipeline.editorialTick(NOW);
    expect((await state(id)).pipeline_state).toBe("content_validated");
  });

  it("fails validation with the reasons when the post would not pass publishing checks", async () => {
    const { id, postId } = await draftedItem({ date: "2027-07-01", time: "11:00" });
    await db.execute(sql`update post set description = 'Too short' where id = ${postId}`);
    await pipeline.editorialTick(NOW);
    const s = await state(id);
    expect(s.pipeline_state).toBe("validation_failed");
    expect(s.pipeline_note).toMatch(/description/i);
  });

  it("under 'Fully automated', waits for a person's approval, schedules at the planned time, publishes then, and the calendar follows at once", async () => {
    await setPolicy({ policy: "auto" });
    const { id, postId } = await draftedItem({ date: "2027-07-01", time: "11:00" });
    await pipeline.editorialTick(NOW);
    // D-181: "Require a person's approval to publish" is on by default.
    expect(await state(id)).toMatchObject({ pipeline_state: "content_validated", pipeline_note: expect.stringContaining("Waiting for a person's approval") });
    expect((await post(postId)).status).toBe("draft");
    await publication.approvePublication(id, ADMIN);
    await pipeline.editorialTick(NOW);
    expect(await state(id)).toMatchObject({ pipeline_state: "scheduled", schedule_origin: "automation" });
    expect(new Date((await post(postId)).published_at!).toISOString()).toBe("2027-07-01T05:30:00.000Z");
    const [auditRow] = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action = 'seo.calendar.auto_schedule' and target = ${id}`));
    expect(auditRow).toBeTruthy();

    expect(await posts.publishDuePosts(at("2027-07-01T05:31:00Z"))).toEqual([postId]);
    const [row] = rowsOf<{ status: string; pipeline_state: string }>(await db.execute(sql`select status, pipeline_state from seo_editorial_calendar where id = ${id}`));
    expect(row).toEqual({ status: "published", pipeline_state: "published" });
  });

  it("does not schedule an undated evergreen item, but does schedule time-sensitive news at once", async () => {
    await setPolicy({ policy: "auto", requireApproval: false });
    const evergreen = await draftedItem({ title: "A practical guide to Kubernetes network policies" });
    const news = await draftedItem({ title: "Kubernetes 1.36 deprecates the legacy in-tree volume plugins", brief: { intent: "news", collection: "news", sources: [{ title: "Kubernetes Blog", url: "https://kubernetes.io/blog/1-36", publisher: "kubernetes.io" }] } });
    await pipeline.editorialTick(NOW);
    expect(await state(evergreen.id)).toMatchObject({ pipeline_state: "content_validated", pipeline_note: expect.stringContaining("no planned date") });
    expect((await state(news.id)).pipeline_state).toBe("scheduled");
    expect(Date.parse((await post(news.postId)).published_at!)).toBe(NOW.getTime() + pipeline.MIN_LEAD_MS);
  });

  it("keeps the per-day limit, and lets time-sensitive news take the slot of an evergreen item the automation scheduled", async () => {
    await setPolicy({ policy: "auto", requireApproval: false, limits: { perDay: 1, perWeek: null, minGapMinutes: null } });
    const first = await draftedItem({ title: "A practical guide to Kubernetes network policies", date: "2027-06-15", time: "15:00" });
    await pipeline.editorialTick(NOW);
    expect(new Date((await post(first.postId)).published_at!).toISOString()).toBe("2027-06-15T09:30:00.000Z");
    const second = await draftedItem({ title: "Hardening EKS node groups with Bottlerocket", date: "2027-06-15", time: "16:00" });
    await pipeline.editorialTick(NOW);
    expect(new Date((await post(second.postId)).published_at!).toISOString()).toBe("2027-06-16T10:30:00.000Z"); // next day, same time

    const news = await draftedItem({ title: "Critical runc container escape fixed in 1.2.9", brief: { intent: "news" } });
    await pipeline.editorialTick(NOW);
    // Today was full: the evergreen item moves to its next free day (same time of day) and the news goes out now.
    expect(Date.parse((await post(news.postId)).published_at!)).toBe(NOW.getTime() + pipeline.MIN_LEAD_MS);
    expect(new Date((await post(first.postId)).published_at!).toISOString()).toBe("2027-06-17T09:30:00.000Z");
    expect(new Date((await post(second.postId)).published_at!).toISOString()).toBe("2027-06-16T10:30:00.000Z");
    const moved = await pipeline.listEvents(first.id);
    expect(moved[0]!.note).toMatch(/make room for time-sensitive news/);
  });

  it("under 'approval', proposes a slot for an undated item and waits for a person", async () => {
    await setPolicy({ policy: "approval", times: ["09:00"] });
    const { id, postId } = await draftedItem();
    await pipeline.editorialTick(NOW);
    expect(await state(id)).toMatchObject({ pipeline_state: "content_validated", target_date: "2027-06-16", target_time: "09:00:00", pipeline_note: expect.stringContaining("Waiting for approval") });
    expect((await post(postId)).status).toBe("draft");
    // The person presses Schedule: it is theirs from now on.
    const r = await sched.scheduleItem(id, ADMIN, "2027-06-16", "09:00", NOW);
    expect(r.scheduled).toBe(true);
    expect(await state(id)).toMatchObject({ pipeline_state: "scheduled", schedule_origin: "person" });
  });

  it("never schedules again an item a person unscheduled", async () => {
    await setPolicy({ policy: "auto", requireApproval: false });
    const { id, postId } = await draftedItem({ date: "2027-07-01", time: "11:00" });
    await pipeline.editorialTick(NOW);
    expect((await post(postId)).status).toBe("scheduled");
    await sched.unscheduleItem(id, ADMIN);
    await pipeline.editorialTick(NOW);
    await pipeline.editorialTick(NOW);
    expect((await post(postId)).status).toBe("draft");
    expect(await state(id)).toMatchObject({ schedule_origin: "person", pipeline_state: "content_validated", pipeline_note: expect.stringContaining("A person controls") });
  });

  it("the emergency pause holds automation-scheduled posts (not people's) and resume publishes them after a fresh check", async () => {
    await setPolicy({ policy: "auto", requireApproval: false });
    const auto = await draftedItem({ date: "2027-07-01", time: "11:00" });
    await pipeline.editorialTick(NOW);
    const manual = await draftedItem({ title: "Hardening EKS node groups with Bottlerocket", date: "2027-07-01", time: "11:30" });
    await pipeline.editorialTick(NOW); // validated; then the person schedules it
    await sched.scheduleItem(manual.id, ADMIN, "2027-07-01", "11:30", NOW);
    await settingsLib.setPaused(true, "Checking a source", { id: "admin", label: "admin" });

    expect(await posts.publishDuePosts(at("2027-07-01T06:05:00Z"))).toEqual([manual.postId]);
    expect((await post(auto.postId)).status).toBe("scheduled");
    expect((await state(auto.id)).pipeline_note).toMatch(/paused: Checking a source/);

    await settingsLib.setPaused(false, "", { id: "admin", label: "admin" });
    expect(await posts.publishDuePosts(at("2027-07-01T06:06:00Z"))).toEqual([auto.postId]);
  });

  it("checks an automation-scheduled post again at its time and holds it back if it no longer passes", async () => {
    await setPolicy({ policy: "auto", requireApproval: false });
    const { id, postId } = await draftedItem({ date: "2027-07-01", time: "11:00" });
    await pipeline.editorialTick(NOW);
    await db.execute(sql`update post set featured_image = null where id = ${postId}`);
    expect(await posts.publishDuePosts(at("2027-07-01T05:31:00Z"))).toEqual([]);
    expect((await post(postId)).status).toBe("draft");
    expect(await state(id)).toMatchObject({ pipeline_state: "validation_failed", schedule_origin: null });
    expect((await state(id)).pipeline_note).toMatch(/no cover image/);
  });

  it("marks the item and its draft failed when the agent does not take the kickoff", async () => {
    const id = (await cal.createItemWithMeta({ title: "Tracing gRPC calls with OpenTelemetry" }, { source: "manual" }))!;
    kickoffStatus = 503;
    await expect(orch.draftNewArticle(id, ADMIN)).rejects.toThrow();
    expect((await state(id)).pipeline_state).toBe("generation_failed");
    const [d] = rowsOf<{ status: string; failure_reason: string }>(await db.execute(sql`select status, failure_reason from seo_drafts where calendar_id = ${id}`));
    expect(d).toMatchObject({ status: "generation_failed", failure_reason: expect.stringContaining("did not start writing") });
  });

  it("with a preparation lead, starts writing a dated item only when its time comes", async () => {
    await setPolicy({ preparation: { leadHours: 24 } });
    const id = (await cal.createItemWithMeta({ title: "Rotating Kubernetes service account tokens", targetDate: "2027-06-20", targetTime: "10:00" }, { source: "manual" }))!;
    expect(await orch.draftIfScheduled(id, ADMIN)).toBeNull();
    await pipeline.editorialTick(NOW);
    expect(agentCalls.filter((c) => c.path.endsWith("/content_research_agent_flow/kickoff"))).toHaveLength(0);
    await db.execute(sql`update setting set updated_at = now() - interval '1 minute' where key = 'editorial_due_drafts_round'`); // the next worker round
    await pipeline.editorialTick(at("2027-06-19T04:30:00Z")); // 10:00 IST the day before
    expect(agentCalls.filter((c) => c.path.endsWith("/content_research_agent_flow/kickoff"))).toHaveLength(1);
    expect((await state(id)).pipeline_state).toBe("article_research");
  });

  it("paused with \"also stop writing and images\", holds back automatic drafts and images until Resume (D-184)", async () => {
    await setPolicy({ paused: true, pauseStopsWork: true });
    const kickoffs = () => agentCalls.filter((c) => c.path.endsWith("/content_research_agent_flow/kickoff")).length;
    // A date picked for an item and a news topic: put on the calendar, not written.
    const picked = (await cal.createItemWithMeta({ title: "Rotating Kubernetes service account tokens", targetDate: "2027-06-20", targetTime: "10:00" }, { source: "manual" }))!;
    expect(await orch.draftIfScheduled(picked, ADMIN)).toBeNull();
    const news = await newsCb.newsScheduleToCalendar(
      { jobId: "44444444-4444-4444-8444-444444444444", jobName: "Cloud native daily", clusterIds: ["c2"], title: "Kubernetes 1.37 ships sidecar resource sharing", sources: [{ title: "Kubernetes Blog", url: "https://kubernetes.io/blog/" }], score: 0.8 },
      NOW,
    );
    // D-353: a news story is a topic now (validation, then ranking), not a calendar entry of its own.
    expect(news).toMatchObject({ existing: false, outcome: "validating", calendarId: null, draftId: null, runId: null });
    // A drafted item without a cover starts no image job; one whose cover a person added moves on.
    const { id: drafted } = await draftedItem({ title: "Debugging Kubernetes DNS timeouts in EKS clusters", date: "2027-07-01", time: "11:00", withCover: false });
    const { id: covered } = await draftedItem({ title: "Pinning container images by digest in Helm charts", date: "2027-07-02", time: "11:00" });
    await pipeline.editorialTick(NOW);
    expect(kickoffs()).toBe(0);
    expect((await state(drafted)).pipeline_state).toBe("article_drafted");
    expect((await state(drafted)).pipeline_note).toContain("Images wait");
    expect((await state(covered)).pipeline_state).not.toBe("article_drafted");
    const jobs = async () => rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job`))[0]!.n;
    expect(await jobs()).toBe(0);
    expect((await state(picked)).pipeline_note).toContain("Writing waits");
    // Resume: the held-back item is written (no preparation lead is set) and the missing cover is requested.
    await settingsLib.setPaused(false, "", { id: "admin", label: "admin@example.com" });
    await pipeline.editorialTick(NOW);
    expect(kickoffs()).toBe(1);
    expect((await state(picked)).pipeline_note).toBeNull();
    // The cover is requested now (these tests have no image model, so the request itself is refused and says so).
    expect((await state(drafted)).pipeline_note).toMatch(/^The cover image could not be requested|^Cover image requested/);
    const [flags] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar where brief ? 'writingDeferred'`));
    expect(flags!.n).toBe(0);
  });

  it("paused without that option still writes and generates as before", async () => {
    await setPolicy({ paused: true });
    const id = (await cal.createItemWithMeta({ title: "Tuning the Linux OOM killer for Kubernetes nodes", targetDate: "2027-06-20", targetTime: "10:00" }, { source: "manual" }))!;
    expect(await orch.draftIfScheduled(id, ADMIN)).not.toBeNull();
    expect(agentCalls.filter((c) => c.path.endsWith("/content_research_agent_flow/kickoff"))).toHaveLength(1);
  });

  it("news topics get no date of their own: the ranking dates them, and a fixed delay is still ignored (D-353)", async () => {
    await setPolicy({ times: ["18:00"] });
    const res = await newsCb.newsScheduleToCalendar(
      { jobId: "44444444-4444-4444-8444-444444444444", jobName: "Cloud native daily", clusterIds: ["c1"], title: "Kubernetes 1.36 lands in-place resize GA", sources: [{ title: "Kubernetes Blog", url: "https://kubernetes.io/blog/x", publisher: "kubernetes.io" }], publishDelayMinutes: 30 },
      NOW,
    );
    expect(res).toMatchObject({ targetDate: null, targetTime: null, calendarId: null, outcome: "validating" });
    const [n] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar`));
    expect(n!.n).toBe(0);
  });
});
