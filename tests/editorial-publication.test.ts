import fs from "node:fs";
import path from "node:path";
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

const lc = await import("@/lib/editorial/lifecycle");
const eligibility = await import("@/lib/editorial/eligibility");
const publication = await import("@/lib/editorial/publication");
const pipeline = await import("@/lib/editorial/pipeline");
const settingsLib = await import("@/lib/editorial/settings");
const cal = await import("@/lib/seo-intel/calendar");
const posts = await import("@/lib/posts");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { migrationsDir } = await import("@/db/migrate");

/**
 * D-181: publication eligibility, the publication attempts (publish_flow's calendar mode and the web app's own), the
 * five lifecycle fields and their history. EDITORIAL_AUTOMATION.md "Publication and lifecycle".
 */

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const AUTHOR = { id: "author", role: "author" as const, label: "author@example.com" };
const API_KEY = { id: "admin", role: "admin" as const, label: "api:k3y9" };
const AUTOMATION = { id: "admin", role: "admin" as const, label: eligibility.AUTOMATION_LABEL };
const TOKEN = "t".repeat(40);
const ENV = { SEO_AGENT_CALLBACK_TOKEN: TOKEN };
const LIVE = "http://localhost:3999";

let db: Db;
const env = { ...process.env };
let agentCalls: { path: string; body: Record<string, unknown> }[] = [];
/** Whether the agent takes calendar publication attempts (publish_flow); otherwise the web app publishes them. */
let agentTakes = false;
/** What the "live site" serves for a post path (SEO_VERIFY_FETCH_ORIGIN). */
let livePage: (path: string) => { status: number; body: string } = () => ({ status: 404, body: "" });

beforeEach(async () => {
  db = await freshDb();
  agentCalls = [];
  agentTakes = false;
  livePage = () => ({ status: 404, body: "" });
  // The sitemap check reads the site's content from the database, as in production (not the fixture files).
  vi.stubEnv("CONTENT_DIR", "");
  (await import("@/lib/content")).invalidateContent();
  Object.assign(process.env, { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_URL: "http://agent.test", SEO_AGENT_TOKEN: "test-token", SITE_URL: "https://jithendar.com", SEO_VERIFY_FETCH_ORIGIN: LIVE });
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.origin === LIVE) {
      const p = livePage(u.pathname);
      return new Response(p.body, { status: p.status, headers: { "Content-Type": "text/html" } });
    }
    agentCalls.push({ path: u.pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    if (u.pathname.startsWith("/editorial/publications/") && !agentTakes) return new Response(JSON.stringify({ error: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
  eligibility.gates.quality = async () => null;
  eligibility.gates.visual = async () => null;
});

async function cover() {
  const [m] = await db
    .insert(schema.media)
    .values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Abstract cover" })
    .returning();
  return { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of a Kubernetes cluster", width: 1376, height: 768 };
}

/** A calendar item whose draft is written, has its cover and passed validation (content_validated). */
async function readyItem(opts: { title?: string; validated?: boolean } = {}) {
  const title = opts.title ?? "Debugging Kubernetes DNS timeouts in EKS clusters";
  const id = (await cal.createItemWithMeta({ title, category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`
    update post set
      body = ${"## Why DNS times out\n\nCoreDNS answers slowly when ndots is high and search domains multiply every lookup.\n\n## Fix it\n\nLower ndots in the pod spec and verify with `kubectl exec`."},
      description = ${`${title}: what goes wrong, how to fix it and how to check that the fix holds.`},
      featured_image = ${JSON.stringify(await cover())}::jsonb
    where id = ${postId}`);
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  if (opts.validated !== false) await publication.markTopicValidated(id, ADMIN, "Checked by the editor in the test.");
  await pipeline.editorialTick(NOW);
  return { id, postId };
}

const NOW = new Date("2027-06-15T04:30:00Z");
const DUE = new Date("2027-07-01T05:31:00Z");
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
const item = async (id: string) =>
  rowsOf<{ pipeline_state: string; pipeline_note: string | null; status: string; publish_attempts: number; next_publish_at: string | null; publication_url: string | null; schedule_origin: string | null }>(
    await db.execute(sql`select pipeline_state, pipeline_note, status, publish_attempts, next_publish_at, publication_url, schedule_origin from seo_editorial_calendar where id = ${id}`),
  )[0]!;
const post = async (id: string) => rowsOf<{ status: string; published_at: string | null; version: number }>(await db.execute(sql`select status, published_at, version from post where id = ${id}`))[0]!;
const attempts = async (calendarId: string) =>
  rowsOf<{ id: string; status: string; executor: string; error_type: string | null; run_id: string | null; verification: { state: string; attempts: number } | null; public_url: string | null }>(
    await db.execute(sql`select id, status, executor, error_type, run_id, verification, public_url from seo_publications where calendar_id = ${calendarId} order by attempt`),
  );
const audits = async (action: string) => rowsOf<{ actor: string; target: string }>(await db.execute(sql`select actor, target from audit_log where action = ${action}`));
const stored = async (id: string) => (await lc.lifecycleSnapshot(id))!.stored;
const setSettings = (over: Record<string, unknown>) => settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, ...over }, { id: "admin", label: "admin@example.com" });
/** A person schedules the post for its planned time (2027-07-01 11:00 IST). */
const schedule = (postId: string, actor = ADMIN) => posts.publishPost(actor, postId, { publishedAt: "2027-07-01T05:30:00.000Z" }, { approvalSource: "schedule" }, NOW);
/**
 * The callbacks run on the clock (as publish_flow's do): the scheduled post's time is moved to a minute ago, as if its
 * time had come. Its approval is untouched (the publication time is not part of what a person approves).
 */
async function dueNow(postId: string): Promise<Date> {
  await db.execute(sql`update post set published_at = now() - interval '1 minute' where id = ${postId}`);
  return new Date();
}
const callback = (id: string, step: "claim" | "publish" | "verify", body: unknown = {}, headers: Record<string, string> = {}) =>
  handleCallback("POST", `/internal/seo-agent/editorial/publications/${id}/${step}`, `Bearer ${TOKEN}`, body, ENV, headers);
const goodPage = (title: string, url: string, description: string) =>
  `<html><head><title>${title} | Jithendar</title><link rel="canonical" href="${url}"><meta name="description" content="${description}"><meta property="og:title" content="${title}"><script type="application/ld+json">[{"@context":"https://schema.org","@type":"TechArticle","headline":"x"}]</script></head><body></body></html>`;

// --- Pure ------------------------------------------------------------------------------------------------------------

describe("lifecycle transitions and derivation (pure)", () => {
  it("allow the documented moves, keep the ends final and explain a refused move in words", () => {
    expect(lc.canTransition("publication", "scheduled", "publishing")).toBe(true);
    expect(lc.canTransition("publication", "publishing", "published")).toBe(true);
    for (const to of lc.PUBLICATION_STATES.filter((s) => s !== "published" && s !== "cancelled")) expect(lc.canTransition("publication", "published", to)).toBe(false);
    for (const to of lc.TOPIC_STATES.filter((s) => s !== "completed" && s !== "in_progress")) expect(lc.canTransition("topic", "completed", to)).toBe(false);
    // D-295: unpublishing in the post editor is the one way back from the ends.
    expect(lc.canTransition("topic", "completed", "in_progress")).toBe(true);
    expect(lc.TRANSITIONS.publication.published).toEqual(["cancelled"]);
    expect(lc.canTransition("publication", "not_scheduled", "published")).toBe(false); // never live without publishing
    expect(lc.canTransition("draft", "not_started", "approved")).toBe(false);
    expect(() => lc.assertTransition("publication", "published", "scheduled", "Schedule")).toThrow(lc.LifecycleError);
    expect(() => lc.assertTransition("publication", "published", "scheduled", "Schedule")).toThrow(/publication is Published, and it cannot become Scheduled/i);
    // Every state of every field is named, and every transition target is a state of that field.
    for (const f of lc.LIFECYCLE_FIELDS) {
      const states = lc.STATES[f] as readonly string[];
      expect(Object.keys(lc.LIFECYCLE_LABELS[f]).sort()).toEqual([...states].sort());
      for (const [from, tos] of Object.entries(lc.TRANSITIONS[f])) {
        expect(states).toContain(from);
        for (const to of tos as readonly string[]) expect(states).toContain(to);
      }
    }
  });

  it("derive the five fields independently, the publication from the post and not the calendar date", () => {
    const base: import("@/lib/editorial/lifecycle").LifecycleSnapshot = { calendarStatus: "planned", pipelineState: "content_validated", targetDate: "2027-07-01", postStatus: "draft", cover: true, candidateValidation: null, validationOverride: false, approvalCurrent: false, requireApproval: true, rejected: false, publicationCancelled: false, latestPublication: null };
    expect(lc.deriveLifecycle(base)).toEqual({ topic: "in_progress", validation: "new", draft: "ready_for_review", asset: "generated", publication: "awaiting_approval" });
    expect(lc.deriveLifecycle({ ...base, approvalCurrent: true, validationOverride: true })).toMatchObject({ validation: "valid", draft: "approved", publication: "approved" });
    expect(lc.deriveLifecycle({ ...base, approvalCurrent: true, postStatus: "scheduled", pipelineState: "scheduled" })).toMatchObject({ publication: "scheduled" });
    expect(lc.deriveLifecycle({ ...base, approvalCurrent: true, postStatus: "scheduled", latestPublication: "claimed" })).toMatchObject({ publication: "publishing" });
    expect(lc.deriveLifecycle({ ...base, requireApproval: false })).toMatchObject({ publication: "planned" });
    expect(lc.deriveLifecycle({ ...base, rejected: true })).toMatchObject({ draft: "rejected" });
    expect(lc.deriveLifecycle({ ...base, publicationCancelled: true })).toMatchObject({ publication: "cancelled", topic: "in_progress" });
    expect(lc.deriveLifecycle({ ...base, pipelineState: "calendar_created", postStatus: null, candidateValidation: "held" })).toMatchObject({ topic: "scheduled", validation: "held", draft: "not_started", publication: "planned" });
    expect(lc.deriveLifecycle({ ...base, pipelineState: "published", postStatus: "published" })).toEqual({ topic: "completed", validation: "new", draft: "approved", asset: "generated", publication: "published" });
    expect(lc.deriveLifecycle({ ...base, visualGate: { required: true, passed: false, status: "blocked" } })).toMatchObject({ asset: "needs_attention" });
  });

  it("only an admin signed in as themselves can approve", () => {
    expect(eligibility.canApprove(ADMIN)).toBe(true);
    expect(eligibility.canApprove(AUTHOR)).toBe(false);
    expect(eligibility.canApprove(API_KEY)).toBe(false);
    expect(eligibility.canApprove(AUTOMATION)).toBe(false);
    expect(eligibility.canApprove({ id: "admin", role: "admin", label: "seo-agent (new_article_flow)" })).toBe(false);
    expect(eligibility.canApprove(null)).toBe(false);
  });
});

// --- Migration -------------------------------------------------------------------------------------------------------

describe("migration 0095 (D-295)", () => {
  it("sends the item unpublished before the fix back to Validated, and leaves a live one alone", async () => {
    const text = fs.readFileSync(path.resolve(migrationsDir(), "0095_unpublished_back_to_validated.sql"), "utf8");
    const run = async (calendarId: string) => {
      for (const stmt of text.replaceAll("3985513c-4fcb-4db5-8a53-aa929408f5a6", calendarId).split("--> statement-breakpoint")) await db.execute(sql.raw(stmt));
    };
    const { id, postId } = await readyItem();
    await posts.publishPost(ADMIN, postId, {}, {}, NOW);
    await run(id); // still live: nothing changes
    expect(await item(id)).toMatchObject({ status: "published", pipeline_state: "published" });
    await db.execute(sql`update post set status = 'draft' where id = ${postId}`); // unpublished before the hook existed
    await run(id);
    expect(await item(id)).toMatchObject({ status: "in_review", pipeline_state: "content_validated", schedule_origin: "person" });
    expect(await attempts(id)).toMatchObject([{ status: "published", error_type: "unpublished" }]);
    await pipeline.editorialTick(NOW);
    expect(await stored(id)).toMatchObject({ topic: "in_progress", publication: "cancelled" });
    await schedule(postId);
    expect((await stored(id)).publication).toBe("scheduled");
  });
});

describe("migration 0078 backfill", () => {
  it("gives existing items the states the code derives, and keeps an admin's Schedule as their approval", async () => {
    const text = fs.readFileSync(path.resolve(migrationsDir(), "0078_publication_lifecycle.sql"), "utf8");
    const squash = (s: string) => s.replace(/\s+/g, " ").trim();
    expect(squash(text)).toContain(squash(lc.CANDIDATE_VALIDATION_SQL));
    const backfill = text.split("--> statement-breakpoint").filter((s) => /^\s*(--[^\n]*\n\s*)*UPDATE "seo_editorial_calendar"/.test(s));
    expect(backfill).toHaveLength(3);

    const made: string[] = [];
    const add = async (title: string, set: { pipeline?: string; status?: string; post?: "draft" | "scheduled" | "published" | null; date?: boolean; origin?: string; by?: string; validation?: string; claimed?: boolean }) => {
      const id = (await cal.createItemWithMeta({ title, ...(set.date === false ? {} : { targetDate: "2027-07-01", targetTime: "11:00" }) }, { source: "manual" }))!;
      if (set.post !== null && set.post !== undefined) {
        const { postId } = await cal.createDraftFromItem(id, ADMIN);
        await db.execute(sql`update post set status = ${set.post}, published_at = ${set.post === "draft" ? null : "2027-07-01T05:30:00Z"}, featured_image = ${JSON.stringify(await cover())}::jsonb where id = ${postId}`);
      }
      await db.execute(sql`update seo_editorial_calendar set pipeline_state = ${set.pipeline ?? "calendar_created"}, status = ${set.status ?? "planned"}, schedule_origin = ${set.origin ?? null}, scheduled_by = ${set.by ?? null} where id = ${id}`);
      if (set.validation) await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, calendar_id, validation_status, validation_claimed_by, validation_claimed_at) values (${crypto.randomUUID()}, ${title}, ${id}, ${set.validation}, ${set.claimed ? "run-1" : null}, ${set.claimed ? new Date().toISOString() : null})`);
      made.push(id);
    };
    await add("Undated idea", { pipeline: "topic_selected", date: false });
    await add("Undated validated idea", { pipeline: "topic_selected", date: false, validation: "valid" });
    await add("Being validated", { pipeline: "topic_selected", date: false, validation: "new", claimed: true });
    await add("Dated, held for a person", { validation: "held" });
    await add("Found invalid", { validation: "invalid" });
    await add("Validation failed", { validation: "failed" });
    await add("Being researched", { pipeline: "article_research", status: "drafting" });
    await add("Drafted", { pipeline: "article_drafted", post: "draft" });
    await add("Images done", { pipeline: "images_generated", post: "draft" });
    await add("Validated content", { pipeline: "content_validated", post: "draft" });
    await add("Scheduled by an admin", { pipeline: "scheduled", post: "scheduled", origin: "person", by: "admin" });
    await add("Scheduled by an author", { pipeline: "scheduled", post: "scheduled", origin: "person", by: "author" });
    await add("Scheduled by the automation", { pipeline: "scheduled", post: "scheduled", origin: "automation" });
    await add("Scheduled state, post a draft", { pipeline: "scheduled", post: "draft" });
    await add("Failed to publish", { pipeline: "publish_failed", post: "draft" });
    await add("Failed validation", { pipeline: "validation_failed", post: "draft" });
    await add("Image failure", { pipeline: "image_generation_failed", post: "draft" });
    await add("Published", { pipeline: "published", status: "published", post: "published", origin: "person", by: "admin" });
    await add("Dropped", { pipeline: "cancelled", status: "dropped", post: "draft" });

    // As before 0078: no states, no approvals. Then the migration's own statements.
    await db.execute(sql`delete from seo_lifecycle_events`);
    await db.execute(sql`update seo_editorial_calendar set topic_state = 'new', validation_state = 'new', draft_state = 'not_started', asset_state = 'pending', publication_state = 'not_scheduled',
      approved_by = null, approved_by_label = null, approved_at = null, approval_source = null, approved_content_hash = null, validation_override_at = null, validation_override_by = null, validation_override_reason = null`);
    for (const stmt of backfill) await db.execute(sql.raw(stmt));

    for (const id of made) {
      const snap = (await lc.lifecycleSnapshot(id, { requireApproval: true }))!;
      expect({ id, ...snap.stored }).toEqual({ id, ...snap.derived });
    }
    expect(new Set(rowsOf<{ v: string }>(await db.execute(sql`select validation_state as v from seo_editorial_calendar`)).map((r) => r.v))).toEqual(new Set(["new", "valid", "processing", "held", "invalid", "failed"]));
    const approvals = rowsOf<{ title: string; approval_source: string }>(await db.execute(sql`select title, approval_source from seo_editorial_calendar where approved_by is not null order by title`));
    expect(approvals).toEqual([
      { title: "Published", approval_source: "schedule" },
      { title: "Scheduled by an admin", approval_source: "schedule" },
    ]);
  });
});

// --- People's actions ------------------------------------------------------------------------------------------------

describe("who may approve, reject, validate and publish", () => {
  it("refuses approval from an author, the automation and an API key (403), and accepts an admin's", async () => {
    const { id } = await readyItem();
    for (const actor of [AUTHOR, AUTOMATION, API_KEY]) await expect(publication.approvePublication(id, actor)).rejects.toMatchObject({ status: 403, code: "forbidden" });
    for (const actor of [AUTHOR, API_KEY]) {
      await expect(publication.rejectDraft(id, actor, "no")).rejects.toMatchObject({ status: 403 });
      await expect(publication.markTopicValidated(id, actor, "trust me")).rejects.toMatchObject({ status: 403 });
      await expect(publication.cancelPublication(id, actor, null)).rejects.toMatchObject({ status: 403 });
      await expect(publication.retryPublication(id, actor)).rejects.toMatchObject({ status: 403 });
    }
    expect((await stored(id)).draft).toBe("ready_for_review");
    const view = await publication.approvePublication(id, ADMIN, { note: "Reads well." });
    expect(view).toMatchObject({ draft: "approved", publication: "approved", approval: { by: "admin@example.com", source: "approve", current: true } });
    expect(await audits("seo.calendar.approve")).toEqual([{ actor: "admin@example.com", target: id }]);
    const events = await lc.listLifecycleEvents(id);
    expect(events.find((e) => e.field === "draft" && e.to === "approved")).toMatchObject({ from: "ready_for_review", actor: "admin@example.com", reason: "Approved: Reads well." });
  });

  it("an API key cannot schedule without a person's approval, nor change the post in the save that schedules it", async () => {
    const { id, postId } = await readyItem();
    await expect(schedule(postId, API_KEY)).rejects.toMatchObject({ status: 409, issues: expect.arrayContaining(["Waiting for a person's approval."]) });
    expect((await post(postId)).status).toBe("draft");
    await publication.approvePublication(id, ADMIN);
    await expect(posts.publishPost(API_KEY, postId, { publishedAt: "2027-07-01T05:30:00.000Z", title: "A different title after approval" }, {}, NOW)).rejects.toMatchObject({ status: 409, issues: ["approval_stale"] });
    expect((await post(postId)).status).toBe("draft");
    await schedule(postId, API_KEY); // what was approved, unchanged
    expect((await post(postId)).status).toBe("scheduled");
    expect((await lc.lifecycleOf(id))!.approval).toMatchObject({ by: "admin@example.com", source: "approve" }); // the key did not become the approver
  });

  it("requires a validated topic (or a person's override with a reason) to schedule or publish", async () => {
    const { id, postId } = await readyItem({ validated: false });
    await expect(posts.publishPost(ADMIN, postId, {}, {}, NOW)).rejects.toMatchObject({ status: 409, issues: [expect.stringMatching(/topic is not validated/)] });
    await expect(schedule(postId)).rejects.toMatchObject({ status: 409 });
    await expect(publication.markTopicValidated(id, ADMIN, "  ")).rejects.toMatchObject({ status: 400, code: "reason_required" });
    const v = await publication.markTopicValidated(id, ADMIN, "Covered by the Q3 plan.");
    expect(v).toMatchObject({ validation: "valid", validationOverride: { by: "admin@example.com", reason: "Covered by the Q3 plan." } });
    await expect(publication.markTopicValidated(id, ADMIN, "again")).rejects.toBeInstanceOf(lc.LifecycleError);
    await schedule(postId);
    expect((await post(postId)).status).toBe("scheduled");
    expect((await lc.lifecycleOf(id))!.approval).toMatchObject({ source: "schedule", current: true }); // the admin's Schedule is their approval
  });

  it("a topic validate_calendar_topic_flow found valid needs no override; one it holds or is still checking does", async () => {
    const { id, postId } = await readyItem({ validated: false });
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, calendar_id, validation_status, validation_claimed_by, validation_claimed_at) values ('fp-1', 'DNS timeouts', ${id}, 'new', 'run-7', now())`);
    expect((await eligibility.publicationEligibility(id, { mode: "schedule" })).reasons[0]).toMatchObject({ requirement: 1, message: "The topic is being validated." });
    await db.execute(sql`update seo_topic_candidates set validation_status = 'held', validation_claimed_by = null where calendar_id = ${id}`);
    await expect(schedule(postId)).rejects.toMatchObject({ issues: [expect.stringMatching(/validation is held for a person/)] });
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where calendar_id = ${id}`);
    await schedule(postId);
    expect(await stored(id)).toMatchObject({ validation: "valid", publication: "scheduled" });
  });

  it("an edit after the approval makes it stale: the publish tick waits and says why, and a new approval lets it go", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await db.execute(sql`update post set body = body || ${"\n\nOne more paragraph added after the approval."}, saved_at = now() where id = ${postId}`);
    expect(await posts.publishDuePosts(DUE)).toEqual([]);
    expect((await post(postId)).status).toBe("scheduled"); // waits; not put back to draft
    expect((await item(id)).pipeline_note).toMatch(/changed after admin@example.com approved it/);
    expect((await stored(id)).publication).toBe("awaiting_approval");
    expect(await attempts(id)).toEqual([]);
    await publication.approvePublication(id, ADMIN);
    expect(await posts.publishDuePosts(plus(DUE, 60_000))).toEqual([postId]);
    expect((await post(postId)).status).toBe("published");
  });

  it("an approver who is no longer an admin no longer counts", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await db.execute(sql`update "user" set role = 'author' where id = 'admin'`);
    expect(await posts.publishDuePosts(DUE)).toEqual([]);
    expect((await stored(id)).publication).toBe("awaiting_approval");
  });

  it("with the setting off, no approval is asked for; a settings save without the field keeps it", async () => {
    await setSettings({ requireApproval: false });
    const { postId, id } = await readyItem();
    await posts.publishPost(API_KEY, postId, { publishedAt: "2027-07-01T05:30:00.000Z" }, {}, NOW);
    expect((await stored(id)).publication).toBe("scheduled");
    const rest: Partial<typeof settingsLib.DEFAULT_EDITORIAL_SETTINGS> = { ...settingsLib.DEFAULT_EDITORIAL_SETTINGS };
    delete rest.requireApproval;
    await settingsLib.saveEditorialSettings({ ...rest, policy: "approval" }, { id: "admin", label: "admin@example.com" });
    expect(await settingsLib.getEditorialSettings()).toMatchObject({ policy: "approval", requireApproval: false });
    expect(await posts.publishDuePosts(DUE)).toEqual([postId]);
  });

  it("reject needs a reason, withdraws the approval and unschedules; an edit reopens the draft", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await expect(publication.rejectDraft(id, ADMIN, " ")).rejects.toMatchObject({ status: 400, code: "reason_required" });
    const v = await publication.rejectDraft(id, ADMIN, "The fix section needs a worked example.");
    expect(v).toMatchObject({ draft: "rejected", approval: null, rejection: { by: "admin@example.com", reason: "The fix section needs a worked example." } });
    expect((await post(postId)).status).toBe("draft");
    expect(await item(id)).toMatchObject({ pipeline_state: "validation_failed", schedule_origin: "person" });
    await new Promise((r) => setTimeout(r, 5));
    await posts.updatePost(ADMIN, postId, { body: "## Worked example\n\nRun `kubectl exec` into the pod and time a lookup before and after lowering ndots." }, { incompleteDrafts: true });
    expect((await lc.lifecycleSnapshot(id))!.derived.draft).not.toBe("rejected");
  });
});

// --- Quality checks --------------------------------------------------------------------------------------------------

describe("quality checks and visual audits at publication time", () => {
  it("a failed quality gate holds the post back with the reason; a running one makes it wait", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    eligibility.gates.quality = async () => ({ required: true, passed: false, status: "running" });
    expect(await posts.publishDuePosts(DUE)).toEqual([]);
    expect((await post(postId)).status).toBe("scheduled");
    expect((await item(id)).pipeline_note).toMatch(/quality checks have not passed/);
    eligibility.gates.quality = async () => ({ required: true, passed: false, status: "blocked" });
    expect(await posts.publishDuePosts(plus(DUE, 60_000))).toEqual([]);
    expect((await post(postId)).status).toBe("draft");
    expect(await item(id)).toMatchObject({ pipeline_state: "validation_failed", pipeline_note: expect.stringMatching(/Not published at its time: The quality checks failed/) });
    expect(await audits("seo.calendar.publish_held")).toHaveLength(1);
    expect(await attempts(id)).toEqual([]);
  });

  it("a failed visual audit refuses a person's Publish now too", async () => {
    const { postId } = await readyItem();
    eligibility.gates.visual = async () => ({ required: true, passed: false, status: "blocked" });
    await expect(posts.publishPost(ADMIN, postId, {}, {}, NOW)).rejects.toMatchObject({ status: 409, issues: ["The visual audit failed."] });
    expect((await post(postId)).status).toBe("draft");
  });

  it("reports image-check failures as the visual audit and the others as the quality checks, once each (D-180)", async () => {
    const { id } = await readyItem();
    const failures = [
      { checkId: "image_alt_text", label: "Alt text", status: "failed", explanation: "Missing." },
      { checkId: "meta_description", label: "Meta description", status: "unverified", explanation: "Not checked." },
    ];
    eligibility.gates.quality = async () => ({ required: true, passed: false, status: "blocked", failures });
    eligibility.gates.visual = async () => ({ required: true, passed: false, status: "blocked", failures: [failures[0]!] });
    const e = await eligibility.publicationEligibility(id, { mode: "schedule" });
    expect(e.reasons.filter((r) => r.requirement === 3 || r.requirement === 4).map((r) => [r.requirement, r.message])).toEqual([
      [3, "The quality checks failed: Meta description (unverified)."],
      [4, "The visual audit failed: Alt text (failed)."],
    ]);
    eligibility.gates.quality = async () => ({ required: true, passed: false, status: "stale", failures: [] });
    eligibility.gates.visual = async () => ({ required: true, passed: false, status: "stale", failures: [] });
    const stale = await eligibility.publicationEligibility(id, { mode: "schedule" });
    expect(stale.reasons.filter((r) => r.requirement === 3 || r.requirement === 4)).toEqual([expect.objectContaining({ code: "quality_pending", kind: "wait" })]);
    // Switched off: nothing is asked of the checks beyond the pipeline's own.
    eligibility.gates.quality = async () => ({ required: false, passed: false, status: "blocked", failures });
    eligibility.gates.visual = async () => ({ required: false, passed: false, status: "blocked", failures });
    expect((await eligibility.publicationEligibility(id, { mode: "schedule" })).reasons.map((r) => r.requirement)).toEqual([5]);
  });

  it("an admin's approval in the quality review is also the publication approval; an API key's is not", async () => {
    const { id } = await readyItem();
    expect(await publication.approvalFromQualityReview(id, API_KEY)).toBe(false);
    expect((await lc.lifecycleOf(id))!.approval).toBeNull();
    expect(await publication.approvalFromQualityReview(id, ADMIN, "Checks read.")).toBe(true);
    expect((await lc.lifecycleOf(id))!).toMatchObject({ draft: "approved", approval: { by: "admin@example.com", source: "quality", current: true } });
  });

  it("a fact-check error on the draft holds it", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, trigger, kind, calendar_id, flags)
      values (${postId}, 'blog', 'ready_for_review', 1, '{}'::jsonb, 'calendar', 'new_article', ${id}, ${JSON.stringify([{ severity: "error", message: "Claims CoreDNS 2.0 exists." }])}::jsonb)`);
    expect(await posts.publishDuePosts(DUE)).toEqual([]);
    expect((await item(id)).pipeline_note).toMatch(/1 fact-check error/);
    expect((await post(postId)).status).toBe("draft");
  });
});

// --- Publishing ------------------------------------------------------------------------------------------------------

describe("publish_flow (calendar mode) through the callbacks", () => {
  it("dispatches the due attempt, claims once, publishes once, replays a lost response and checks the live page", async () => {
    agentTakes = true;
    const { id, postId } = await readyItem();
    await schedule(postId);
    const t = await dueNow(postId);
    expect(await posts.publishDuePosts(t)).toEqual([]); // handed over, not published here
    const [a] = await attempts(id);
    expect(a).toMatchObject({ status: "pending", executor: "flow" });
    expect(agentCalls.map((c) => c.path)).toContain(`/editorial/publications/${a!.id}/start`);
    expect((await stored(id)).publication).toBe("publishing");
    // A second tick while the attempt is pending does not start another.
    expect(await posts.publishDuePosts(plus(t, 30_000))).toEqual([]);
    expect(await attempts(id)).toHaveLength(1);

    const claim = await callback(a!.id, "claim", { runId: "run-1" });
    expect(claim).toMatchObject({ status: 200, body: { claimed: true, status: "claimed" } });
    expect(await callback(a!.id, "claim", { runId: "run-2" })).toMatchObject({ status: 200, body: { claimed: false, status: "claimed" } });
    expect(await callback(a!.id, "publish", {}, { "idempotency-key": `publication:${a!.id}` })).toMatchObject({ status: 200, body: { status: "published", publicUrl: expect.stringMatching(/^https:\/\/jithendar\.com\/\w+\//) } });
    const replay = await callback(a!.id, "publish");
    expect(replay).toMatchObject({ status: 200, body: { status: "published", replayed: true } });
    expect((await post(postId)).status).toBe("published");
    expect(await item(id)).toMatchObject({ status: "published", pipeline_state: "published", publication_url: expect.stringContaining("jithendar.com") });
    expect(await stored(id)).toMatchObject({ topic: "completed", draft: "approved", publication: "published" });
    const pub = (await attempts(id))[0]!;
    expect(pub).toMatchObject({ status: "published", run_id: "run-1" });

    const p = rowsOf<{ title: string; collection: string; slug: string; description: string }>(await db.execute(sql`select title, collection, slug, description from post where id = ${postId}`))[0]!;
    const url = `https://jithendar.com/${p.collection}/${p.slug}`;
    livePage = (path) => (path === `/${p.collection}/${p.slug}` ? { status: 200, body: goodPage(p.title, url, p.description) } : { status: 404, body: "" });
    expect(await callback(a!.id, "verify", { attempt: 1, final: false })).toMatchObject({ status: 200, body: { state: "passed", attempts: 1 } });
    expect(await audits("seo.calendar.publication_verified")).toEqual([{ actor: "publish_flow", target: id }]);
    // The history: every field's change, who made it.
    const events = await lc.listLifecycleEvents(id);
    expect(events.filter((e) => e.field === "publication").map((e) => `${e.from}->${e.to}`)).toEqual(expect.arrayContaining(["scheduled->publishing", "publishing->published"]));
    expect(events.some((e) => e.detail?.outOfOrder)).toBe(false);
  });

  it("refuses a claim or a publish once the post is no longer eligible, and a bad token or id", async () => {
    agentTakes = true;
    const { id, postId } = await readyItem();
    await schedule(postId);
    await posts.publishDuePosts(await dueNow(postId));
    const [a] = await attempts(id);
    await db.execute(sql`update post set title = 'Changed while waiting for the agent', saved_at = now() where id = ${postId}`);
    const claim = await callback(a!.id, "claim", { runId: "run-1" });
    expect(claim).toMatchObject({ status: 200, body: { claimed: false, status: "cancelled", reasons: [expect.stringMatching(/approve it again/)] } });
    expect(await callback(a!.id, "publish")).toMatchObject({ status: 409, body: { code: "not_claimed" } });
    expect((await post(postId)).status).toBe("scheduled");
    expect(await handleCallback("POST", `/internal/seo-agent/editorial/publications/${a!.id}/claim`, "Bearer wrong", {}, ENV)).toMatchObject({ status: 401 });
    expect(await callback("not-a-uuid", "claim")).toMatchObject({ status: 400 });
  });

  it("the web app publishes when publish_flow cannot be started, and checks the live page in its sweep", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    expect(await posts.publishDuePosts(DUE)).toEqual([postId]);
    const [a] = await attempts(id);
    expect(a).toMatchObject({ status: "published", executor: "web", verification: { state: "pending" } });
    const p = rowsOf<{ title: string; collection: string; slug: string; description: string }>(await db.execute(sql`select title, collection, slug, description from post where id = ${postId}`))[0]!;
    const url = `https://jithendar.com/${p.collection}/${p.slug}`;
    // Not due yet; then the page is still the old one twice; then the last try fails: audited, the admins alerted, still published.
    expect((await publication.publicationSweep(plus(DUE, 10_000))).verified).toBe(0);
    livePage = () => ({ status: 200, body: goodPage("Old title", url, p.description) });
    const t1 = plus(DUE, publication.VERIFY_DELAYS_MS[0] + 1_000);
    expect((await publication.publicationSweep(t1)).verified).toBe(1);
    expect((await attempts(id))[0]!.verification).toMatchObject({ state: "retrying", attempts: 1 });
    const t2 = plus(t1, publication.VERIFY_DELAYS_MS[1] + 1_000);
    expect((await publication.publicationSweep(t2)).verified).toBe(1);
    const t3 = plus(t2, publication.VERIFY_DELAYS_MS[2] + 1_000);
    expect((await publication.publicationSweep(t3)).verified).toBe(1);
    expect((await attempts(id))[0]!.verification).toMatchObject({ state: "failed", attempts: 3 });
    expect(await audits("seo.calendar.publication_verification_failed")).toHaveLength(1);
    expect((await post(postId)).status).toBe("published");
    expect((await publication.publicationSweep(plus(t3, 600_000))).verified).toBe(0); // done
    // A person checks again once the page is right.
    livePage = () => ({ status: 200, body: goodPage(p.title, url, p.description) });
    expect(await publication.verifyAgain(id, ADMIN)).toMatchObject({ state: "passed" });
    await expect(publication.verifyAgain(id, API_KEY)).rejects.toMatchObject({ status: 403 });
  });

  it("the live check fails on a wrong canonical or a missing meta description", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await posts.publishDuePosts(DUE);
    const p = rowsOf<{ title: string; collection: string; slug: string }>(await db.execute(sql`select title, collection, slug from post where id = ${postId}`))[0]!;
    livePage = () => ({ status: 200, body: goodPage(p.title, "https://jithendar.com/blog/somewhere-else", "").replace(/<meta name="description"[^>]*>/, "") });
    const v = await publication.verifyAgain(id, ADMIN);
    expect(v.state).toBe("failed");
    expect(v.checks!.filter((c) => !c.ok).map((c) => c.key).sort()).toEqual(["canonical", "metadata"]);
  });
});

describe("checks after publication (D-354): revision, follow-up, sitemap, internal links, promotion", () => {
  /** Published on time; the live page as served. The checks run a minute after the publication time. */
  async function published(body = "") {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await posts.publishDuePosts(DUE);
    const p = rowsOf<{ title: string; collection: string; slug: string; description: string }>(await db.execute(sql`select title, collection, slug, description from post where id = ${postId}`))[0]!;
    const url = `https://jithendar.com/${p.collection}/${p.slug}`;
    livePage = () => ({ status: 200, body: goodPage(p.title, url, p.description).replace("<body></body>", `<body><article>${body}</article></body>`) });
    const check = async () => publication.verifyAgain(id, ADMIN, { now: plus(DUE, 60_000) });
    const byKey = async () => Object.fromEntries((await check()).checks!.map((c) => [c.key, c]));
    return { id, postId, path: `/${p.collection}/${p.slug}`, check, byKey };
  }

  it("pass when the page is in the sitemap, the follow-up ran and the article links only to published articles", async () => {
    const { check, byKey, path } = await published('<a href="/blog">All posts</a> <a href="https://example.org/x">elsewhere</a>');
    const v = await check();
    expect(v.state).toBe("passed");
    const c = await byKey();
    expect(c.revision).toMatchObject({ ok: true, detail: expect.stringContaining("is the live one") });
    expect(c.follow_up).toMatchObject({ ok: true });
    expect(c.sitemap).toMatchObject({ ok: true, detail: `listed in /sitemap.xml as ${path}` });
    expect(c.internal_links).toMatchObject({ ok: true, detail: expect.stringContaining("no links to other articles") });
    expect(c.promotion).toMatchObject({ ok: true, detail: expect.stringContaining("handed to promotion") });
  });

  it("fail on a link to an article that is not published, and name it", async () => {
    const { check, byKey } = await published('<a href="/blog/never-published">a draft</a> <a href="https://jithendar.com/news/also-missing/">gone</a>');
    expect((await check()).state).toBe("failed");
    expect((await byKey()).internal_links).toMatchObject({ ok: false, detail: expect.stringMatching(/2 articles that are not published: \/blog\/never-published, \/news\/also-missing/) });
  });

  it("accept a noindex post that the sitemap leaves out on purpose, and say why", async () => {
    const { postId, byKey } = await published();
    await db.execute(sql`update post set noindex = true where id = ${postId}`);
    (await import("@/lib/content")).invalidateContent();
    const c = await byKey();
    expect(c.sitemap).toMatchObject({ ok: true, detail: "left out of the sitemap on purpose: the post is marked noindex" });
    expect(c.promotion).toMatchObject({ ok: true, detail: expect.stringContaining("not handed to promotion") });
  });

  it("fail while the follow-up has not finished, and pass once the editorial tick finishes it without publishing again", async () => {
    const { id, postId, check, byKey } = await published();
    await db.execute(sql`update seo_publications set after_publish_at = null, after_publish_error = 'The CDN purge timed out.' where calendar_id = ${id}`);
    const c = await byKey();
    expect(c.follow_up).toMatchObject({ ok: false, detail: expect.stringContaining("The CDN purge timed out.") });
    expect(c.follow_up!.detail).toContain("without publishing again");
    const version = (await post(postId)).version;
    await publication.publicationSweep(plus(DUE, 120_000));
    expect((await check()).state).toBe("passed");
    expect((await post(postId)).version).toBe(version);
    expect((await attempts(id)).filter((a) => a.status === "published")).toHaveLength(1);
  });

  it("say when the post was edited after the published version", async () => {
    const { postId, byKey } = await published();
    await db.execute(sql`update post set version = version + 1 where id = ${postId}`);
    expect((await byKey()).revision).toMatchObject({ ok: true, detail: expect.stringMatching(/^published version \d+; edited since, version \d+ is live$/) });
  });

  it("do not list a post whose publication time has not come yet as missing from the sitemap", async () => {
    const { id } = await published();
    const v = await publication.verifyAgain(id, ADMIN, { now: plus(DUE, -3_600_000) });
    expect(v.checks!.find((c) => c.key === "sitemap")).toMatchObject({ ok: true, detail: expect.stringContaining("has not come yet") });
  });

  it("find the links inside the article to the site's own articles", async () => {
    const { internalArticleLinks } = await import("@/lib/editorial/after-publish-checks");
    const html = '<nav><a href="/blog/in-the-menu">menu</a></nav><article><a href="/blog/one">1</a><a href="https://jithendar.com/news/two/?utm=x">2</a><a href="//evil.test/blog/x">3</a><a href="/category/kubernetes">4</a><a href="/blog/one#part">5</a><a href="https://example.org/blog/three">6</a></article>';
    expect(internalArticleLinks(html, "https://jithendar.com").sort()).toEqual(["/blog/one", "/news/two"]);
  });
});

describe("rollback to an earlier published version (D-354)", () => {
  const NEW_BODY = "## Why DNS times out\n\nAn edit after publishing that the editor wants to take back.";
  /** Published on time (version v1), then edited live (v1 + 1). The live page is served as published. */
  async function editedAfterPublishing() {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await posts.publishDuePosts(DUE);
    const v1 = (await post(postId)).version;
    const p = rowsOf<{ title: string; collection: string; slug: string; description: string; body: string; hash: string }>(
      await db.execute(sql`select title, collection, slug, description, body, editorial_content_hash(id) as hash from post where id = ${postId}`),
    )[0]!;
    const url = `https://jithendar.com/${p.collection}/${p.slug}`;
    livePage = () => ({ status: 200, body: goodPage(p.title, url, p.description) });
    await posts.updatePost(ADMIN, postId, { body: NEW_BODY });
    return { id, postId, v1, v2: v1 + 1, original: p };
  }
  const records = async (id: string) =>
    rowsOf<{ event: string; actor: string; post_version: number; content_hash: string; detail: Record<string, unknown> }>(
      await db.execute(sql`select event, actor, post_version, content_hash, detail from seo_publication_audit where calendar_id = ${id} order by created_at`),
    );

  it("offers the versions this item published, restores one exactly, approves it and records it in one step", async () => {
    const { id, postId, v1, v2, original } = await editedAfterPublishing();
    const view = (await publication.publicationView(id, ADMIN))!;
    expect(view.actions.rollback).toBe(true);
    expect(view.rollback).toMatchObject({ currentVersion: v2, targets: [{ version: v1 }] });
    expect((await publication.publicationView(id, API_KEY))!.actions.rollback).toBe(false);

    const r = await publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v2, reason: "The edit broke the worked example." });
    expect(r).toMatchObject({ version: v2 + 1, restoredVersion: v1, verification: { state: "passed" } });
    const now = rowsOf<{ body: string; status: string; hash: string; collection: string; slug: string }>(
      await db.execute(sql`select body, status, collection, slug, editorial_content_hash(id) as hash from post where id = ${postId}`),
    )[0]!;
    expect(now).toMatchObject({ body: original.body, status: "published", hash: original.hash, collection: original.collection, slug: original.slug });
    // History is kept: the edit's revision is still there, and the rollback is a revision of its own.
    const revs = rowsOf<{ version: number; reason: string }>(await db.execute(sql`select version, reason from revision where entity = 'post' and entity_id = ${postId} order by version`));
    expect(revs.map((x) => x.version)).toEqual(expect.arrayContaining([v1, v2, v2 + 1]));
    expect(revs.find((x) => x.version === v2 + 1)!.reason).toBe("rollback");
    // The approval and the governance record, bound to the restored content.
    const recs = await records(id);
    const approved = recs.filter((x) => x.event === "approved").at(-1)!;
    expect(approved).toMatchObject({ actor: ADMIN.label, post_version: v2 + 1, content_hash: original.hash, detail: { note: "Rollback to version " + v1 + ": The edit broke the worked example." } });
    expect(recs.find((x) => x.event === "rolled_back")).toMatchObject({ actor: ADMIN.label, post_version: v2 + 1, content_hash: original.hash, detail: { fromVersion: v2, restoredVersion: v1, reason: "The edit broke the worked example." } });
    expect((await lc.lifecycleSnapshot(id))!.snapshot.approvalCurrent).toBe(true);
    expect(await audits("seo.calendar.publication_rolled_back")).toEqual([{ actor: ADMIN.label, target: id }]);
    // Nothing published again: still one published attempt.
    expect((await attempts(id)).filter((a) => a.status === "published")).toHaveLength(1);
    // The live content is the restored one, so there is nothing left to roll back to.
    expect((await publication.rollbackTargets(id)).targets).toEqual([]);
  });

  it("takes an admin signed in as themselves and a reason; an API key or the automation is refused", async () => {
    const { id, v1, v2 } = await editedAfterPublishing();
    await expect(publication.rollbackToVersion(id, API_KEY, { version: v1, expectedVersion: v2, reason: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(publication.rollbackToVersion(id, { id: "author", role: "author" as const, label: "author@example.com" }, { version: v1, expectedVersion: v2, reason: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v2, reason: "  " })).rejects.toMatchObject({ status: 400 });
    expect((await records(id)).some((x) => x.event === "rolled_back")).toBe(false);
  });

  it("refuses a stale view, a version this item never published and a version with another URL, changing nothing", async () => {
    const { id, postId, v1, v2 } = await editedAfterPublishing();
    await expect(publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v1, reason: "stale" })).rejects.toMatchObject({ status: 409, code: "conflict" });
    await expect(publication.rollbackToVersion(id, ADMIN, { version: v2, expectedVersion: v2, reason: "the live one" })).rejects.toMatchObject({ status: 409, code: "not_a_target" });
    await expect(publication.rollbackToVersion(id, ADMIN, { version: 1, expectedVersion: v2, reason: "never published" })).rejects.toMatchObject({ status: 409 });
    await posts.updatePost(ADMIN, postId, { slug: "dns-timeouts-moved" });
    await expect(publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v2 + 1, reason: "moved" })).rejects.toMatchObject({ status: 409, code: "url_changed" });
    expect((await post(postId)).version).toBe(v2 + 1);
    expect((await records(id)).some((x) => x.event === "rolled_back")).toBe(false);
  });

  it("two people rolling back at once: one wins, the other is told the post changed", async () => {
    const { id, postId, v1, v2 } = await editedAfterPublishing();
    const tries = await Promise.allSettled([
      publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v2, reason: "first" }),
      publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v2, reason: "second" }),
    ]);
    expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    expect((tries.find((t) => t.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    expect((await post(postId)).version).toBe(v2 + 1);
    expect((await records(id)).filter((x) => x.event === "rolled_back")).toHaveLength(1);
  });

  it("an unpublished post has nothing to roll back", async () => {
    const { id, postId, v1 } = await editedAfterPublishing();
    await posts.updatePost(ADMIN, postId, { status: "draft" }, { reason: "unpublish" });
    expect((await publication.rollbackTargets(id)).targets).toEqual([]);
    await expect(publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: (await post(postId)).version, reason: "x" })).rejects.toMatchObject({ status: 409, code: "not_published" });
  });
});

describe("Phase 12 resilience: time zones, changed schedules, provider failures, duplicate callbacks, interruptions", () => {
  const published = async (id: string) => (await attempts(id)).filter((a) => a.status === "published");

  describe("time zone boundaries", () => {
    it("publishes at the scheduled instant to the millisecond, not before", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId); // 2027-07-01 11:00 in Asia/Kolkata = 05:30 UTC
      expect(await posts.publishDuePosts(new Date("2027-07-01T05:29:59.999Z"))).toEqual([]);
      expect((await post(postId)).status).toBe("scheduled");
      expect(await posts.publishDuePosts(new Date("2027-07-01T05:30:00.000Z"))).toEqual([postId]);
      expect(await published(id)).toHaveLength(1);
    });

    it("a local time just after midnight is published on the previous UTC day", async () => {
      const at = pipeline.publishAtOf("2027-07-01", "02:00", "Asia/Kolkata");
      expect(at.toISOString()).toBe("2027-06-30T20:30:00.000Z");
      const { id, postId } = await readyItem();
      await posts.publishPost(ADMIN, postId, { publishedAt: at.toISOString() }, { approvalSource: "schedule" }, NOW);
      expect(await posts.publishDuePosts(new Date("2027-06-30T20:29:59.999Z"))).toEqual([]);
      expect(await posts.publishDuePosts(new Date("2027-06-30T20:30:00.000Z"))).toEqual([postId]);
      expect(new Date((await post(postId)).published_at!).toISOString()).toBe("2027-06-30T20:30:00.000Z");
      expect(await published(id)).toHaveLength(1);
    });

    it("around daylight saving, a skipped or repeated local hour resolves to one instant and publishes once", async () => {
      // America/New_York: 2028-03-12 02:30 does not exist (clocks jump to 03:00); 2027-11-07 01:30 happens twice.
      expect(pipeline.publishAtOf("2028-03-12", "02:30", "America/New_York").toISOString()).toBe("2028-03-12T06:30:00.000Z");
      const repeated = pipeline.publishAtOf("2027-11-07", "01:30", "America/New_York");
      expect(repeated.toISOString()).toBe("2027-11-07T05:30:00.000Z"); // the earlier one (EDT)
      const { id, postId } = await readyItem();
      await posts.publishPost(ADMIN, postId, { publishedAt: repeated.toISOString() }, { approvalSource: "schedule" }, NOW);
      expect(await posts.publishDuePosts(plus(repeated, -1))).toEqual([]);
      expect(await posts.publishDuePosts(repeated)).toEqual([postId]);
      // The second 01:30 (EST, an hour later) publishes nothing more.
      expect(await posts.publishDuePosts(plus(repeated, 3_600_000))).toEqual([]);
      expect(await published(id)).toHaveLength(1);
    });
  });

  describe("changed scheduling", () => {
    it("a time moved later after the approval: nothing at the old time, one publication at the new one, approval kept", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId);
      const later = new Date("2027-07-02T05:30:00.000Z");
      await posts.updatePost(ADMIN, postId, { publishedAt: later.toISOString() });
      expect((await lc.lifecycleSnapshot(id))!.snapshot.approvalCurrent).toBe(true);
      expect(await posts.publishDuePosts(DUE)).toEqual([]);
      expect((await post(postId)).status).toBe("scheduled");
      expect(await posts.publishDuePosts(later)).toEqual([postId]);
      expect(await posts.publishDuePosts(plus(later, 60_000))).toEqual([]);
      expect(await published(id)).toHaveLength(1);
    });

    it("a time moved earlier publishes at the new time, once", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId);
      const earlier = new Date("2027-06-30T05:30:00.000Z");
      await posts.updatePost(ADMIN, postId, { publishedAt: earlier.toISOString() });
      expect(await posts.publishDuePosts(earlier)).toEqual([postId]);
      expect(await posts.publishDuePosts(DUE)).toEqual([]);
      expect(await published(id)).toHaveLength(1);
    });

    it("turning the approval requirement on after scheduling holds an unapproved post at its time", async () => {
      await setSettings({ requireApproval: false });
      const { id, postId } = await readyItem();
      await posts.publishPost(ADMIN, postId, { publishedAt: "2027-07-01T05:30:00.000Z" }, {}, NOW);
      await db.execute(sql`update seo_editorial_calendar set approved_by = null, approved_at = null, approved_content_hash = null, approval_source = null where id = ${id}`);
      await setSettings({ requireApproval: true });
      expect(await posts.publishDuePosts(DUE)).toEqual([]);
      expect((await post(postId)).status).toBe("scheduled");
      expect(await published(id)).toHaveLength(0);
    });
  });

  describe("provider failures", () => {
    it("a live page that cannot be reached is retried, never published again, and alerts after the last try", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId);
      await posts.publishDuePosts(DUE);
      livePage = () => {
        throw new Error("connect ECONNREFUSED");
      };
      let t = DUE;
      for (const delay of publication.VERIFY_DELAYS_MS) {
        t = plus(t, delay + 1_000);
        expect((await publication.publicationSweep(t)).verified).toBe(1);
      }
      const [a] = await attempts(id);
      expect(a!.verification).toMatchObject({ state: "failed", attempts: publication.VERIFY_DELAYS_MS.length });
      expect((a!.verification as unknown as { checks: { key: string; ok: boolean }[] }).checks.find((c) => c.key === "fetch")).toMatchObject({ ok: false });
      expect(await audits("seo.calendar.publication_verification_failed")).toHaveLength(1);
      expect((await post(postId)).status).toBe("published");
      expect(await published(id)).toHaveLength(1);
    });

    it("a follow-up provider that fails is recorded, retried by the sweep without publishing again, and finished once it recovers", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId);
      await db.execute(sql.raw(`create or replace function fail_calendar_url() returns trigger language plpgsql as $$ begin if new.publication_url is not null then raise exception 'provider unavailable'; end if; return new; end $$`));
      await db.execute(sql.raw(`create trigger fail_calendar_url before update on seo_editorial_calendar for each row execute function fail_calendar_url()`));
      expect(await posts.publishDuePosts(DUE)).toEqual([postId]);
      const state = async () => rowsOf<{ at: string | null; error: string | null; n: number }>(await db.execute(sql`select after_publish_at as at, after_publish_error as error, after_publish_attempts as n from seo_publications where calendar_id = ${id}`))[0]!;
      expect(await state()).toMatchObject({ at: null, error: expect.stringContaining("public URL") });
      const version = (await post(postId)).version;
      const later = plus(DUE, publication.AFTER_PUBLISH_GRACE_MS + 60_000);
      await db.execute(sql`update seo_publications set published_at = ${plus(DUE, -publication.AFTER_PUBLISH_GRACE_MS).toISOString()} where calendar_id = ${id}`);
      await publication.publicationSweep(later);
      expect((await state()).at).toBeNull();
      await db.execute(sql.raw(`drop trigger fail_calendar_url on seo_editorial_calendar`));
      await publication.publicationSweep(plus(later, 60_000));
      expect((await state()).at).not.toBeNull();
      expect((await post(postId)).version).toBe(version);
      expect(await published(id)).toHaveLength(1);
      const events = rowsOf<{ event: string }>(await db.execute(sql`select event from seo_publication_audit where calendar_id = ${id} and event like 'follow_up%' order by created_at`)).map((r) => r.event);
      expect(events.filter((e) => e === "follow_up_done")).toHaveLength(1);
      expect(events).toContain("follow_up_failed");
    });
  });

  describe("duplicate callbacks", () => {
    async function publishedByFlow() {
      agentTakes = true;
      const { id, postId } = await readyItem();
      await schedule(postId);
      await posts.publishDuePosts(await dueNow(postId));
      const [a] = await attempts(id);
      await callback(a!.id, "claim", { runId: "run-1" });
      expect(await callback(a!.id, "publish", { runId: "run-1" })).toMatchObject({ status: 200 });
      const p = rowsOf<{ title: string; collection: string; slug: string; description: string }>(await db.execute(sql`select title, collection, slug, description from post where id = ${postId}`))[0]!;
      livePage = () => ({ status: 200, body: goodPage(p.title, `https://jithendar.com/${p.collection}/${p.slug}`, p.description) });
      return { id, postId, pubId: a!.id };
    }

    it("a claim that arrives again after the publication changes nothing", async () => {
      const { id, pubId } = await publishedByFlow();
      expect(await callback(pubId, "claim", { runId: "run-1" })).toMatchObject({ status: 200, body: { claimed: false, status: "published" } });
      expect(await callback(pubId, "claim", { runId: "run-2" })).toMatchObject({ status: 200, body: { claimed: false } });
      expect((await attempts(id))[0]).toMatchObject({ status: "published", run_id: "run-1" });
    });

    it("the same live-check callback twice stores one result and publishes nothing", async () => {
      const { id, postId, pubId } = await publishedByFlow();
      const version = (await post(postId)).version;
      const [a, b] = await Promise.all([callback(pubId, "verify", { attempt: 1, final: false }), callback(pubId, "verify", { attempt: 1, final: false })]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect((await attempts(id))[0]!.verification).toMatchObject({ state: "passed", attempts: 1 });
      expect((await post(postId)).version).toBe(version);
      expect(await published(id)).toHaveLength(1);
    });

    it("a rollback sent twice (a double click or a retried request) rolls back once", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId);
      await posts.publishDuePosts(DUE);
      const v1 = (await post(postId)).version;
      await posts.updatePost(ADMIN, postId, { body: "## Changed\n\nA live edit." });
      const input = { version: v1, expectedVersion: v1 + 1, reason: "Take the edit back." };
      await publication.rollbackToVersion(id, ADMIN, input);
      await expect(publication.rollbackToVersion(id, ADMIN, input)).rejects.toMatchObject({ status: 409 });
      expect((await post(postId)).version).toBe(v1 + 2);
      expect(rowsOf(await db.execute(sql`select 1 from seo_publication_audit where calendar_id = ${id} and event = 'rolled_back'`))).toHaveLength(1);
    });
  });

  describe("interrupted execution", () => {
    it("a rollback interrupted inside its transaction changes nothing: no new version, approval or record", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId);
      await posts.publishDuePosts(DUE);
      const v1 = (await post(postId)).version;
      await posts.updatePost(ADMIN, postId, { body: "## Changed\n\nA live edit." });
      const before = rowsOf<{ body: string; approved_at: string | null }>(await db.execute(sql`select p.body, c.approved_at from post p join seo_editorial_calendar c on c.post_id = p.id where p.id = ${postId}`))[0]!;
      await db.execute(sql.raw(`create or replace function fail_rollback() returns trigger language plpgsql as $$ begin if new.event = 'rolled_back' then raise exception 'connection reset'; end if; return new; end $$`));
      await db.execute(sql.raw(`create trigger fail_rollback before insert on seo_publication_audit for each row execute function fail_rollback()`));
      await expect(publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v1 + 1, reason: "Take the edit back." })).rejects.toThrow();
      const after = rowsOf<{ body: string; approved_at: string | null; version: number }>(await db.execute(sql`select p.body, p.version, c.approved_at from post p join seo_editorial_calendar c on c.post_id = p.id where p.id = ${postId}`))[0]!;
      expect(after).toMatchObject({ body: before.body, version: v1 + 1 });
      expect(String(after.approved_at)).toBe(String(before.approved_at));
      expect(rowsOf(await db.execute(sql`select 1 from revision where entity = 'post' and entity_id = ${postId} and reason = 'rollback'`))).toHaveLength(0);
      await db.execute(sql.raw(`drop trigger fail_rollback on seo_publication_audit`));
      // Once the failure is gone, the same rollback goes through.
      expect(await publication.rollbackToVersion(id, ADMIN, { version: v1, expectedVersion: v1 + 1, reason: "Take the edit back." })).toMatchObject({ restoredVersion: v1 });
    });

    it("a live check interrupted half-way is taken up again by the sweep", async () => {
      const { id, postId } = await readyItem();
      await schedule(postId);
      await posts.publishDuePosts(DUE);
      // As if the process stopped while checking: the attempt still says pending, with its due time passed.
      const [a] = await attempts(id);
      expect(a!.verification).toMatchObject({ state: "pending" });
      const p = rowsOf<{ title: string; collection: string; slug: string; description: string }>(await db.execute(sql`select title, collection, slug, description from post where id = ${postId}`))[0]!;
      livePage = () => ({ status: 200, body: goodPage(p.title, `https://jithendar.com/${p.collection}/${p.slug}`, p.description) });
      expect((await publication.publicationSweep(plus(DUE, publication.VERIFY_DELAYS_MS[0] + 1_000))).verified).toBe(1);
      expect((await attempts(id))[0]!.verification).toMatchObject({ state: "passed" });
      expect(await published(id)).toHaveLength(1);
    });
  });
});

describe("duplicate prevention", () => {
  it("allows one attempt in progress per item and one published attempt per post", async () => {
    const { id, postId } = await readyItem();
    const insert = (status: string) => db.execute(sql`insert into seo_publications (calendar_id, post_id, attempt, trigger, requested_by, executor, status) values (${id}, ${postId}, ${Math.floor(Math.random() * 1e6)}, 'schedule', 'scheduler', 'web', ${status})`);
    await insert("pending");
    await expect(insert("claimed")).rejects.toThrow();
    await db.execute(sql`update seo_publications set status = 'published' where calendar_id = ${id}`);
    await expect(insert("published")).rejects.toThrow();
  });

  it("two publish ticks at once publish the post once", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    const [a, b] = await Promise.all([posts.publishDuePosts(DUE), posts.publishDuePosts(DUE)]);
    expect([...a, ...b]).toEqual([postId]);
    expect((await attempts(id)).filter((x) => x.status === "published")).toHaveLength(1);
    expect(rowsOf(await db.execute(sql`select 1 from audit_log where action = 'post.publish' and target = ${postId}`)).length).toBeLessThanOrEqual(1);
  });

  it("refuses an item whose post already has a published attempt, and puts the post back to draft", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await db.execute(sql`insert into seo_publications (calendar_id, post_id, attempt, trigger, requested_by, executor, status, published_at) values (${id}, ${postId}, 1, 'editor', 'admin@example.com', 'web', 'published', now())`);
    expect(await posts.publishDuePosts(DUE)).toEqual([]);
    expect((await post(postId)).status).toBe("draft");
    expect((await item(id)).pipeline_note).toMatch(/already published/);
    expect(await audits("seo.calendar.publish_refused")).toHaveLength(1);
  });

  it("a person's Publish now records the published attempt; scheduling it again is refused", async () => {
    const { id, postId } = await readyItem();
    await posts.publishPost(ADMIN, postId, {}, {}, NOW);
    expect(await attempts(id)).toMatchObject([{ status: "published", executor: "web" }]);
    expect(await stored(id)).toMatchObject({ publication: "published", topic: "completed" });
    await expect(publication.approvePublication(id, ADMIN)).rejects.toBeInstanceOf(lc.LifecycleError);
    await expect(publication.cancelPublication(id, ADMIN, null)).rejects.toBeInstanceOf(lc.LifecycleError);
  });

  it("unpublishing in the post editor sends the item back to Validated; scheduling it again works as usual (D-295)", async () => {
    const { id, postId } = await readyItem();
    await posts.publishPost(ADMIN, postId, {}, {}, NOW);
    expect(await item(id)).toMatchObject({ status: "published", pipeline_state: "published" });
    await posts.updatePost(ADMIN, postId, { status: "draft" }, { reason: "unpublish" });
    expect(await item(id)).toMatchObject({ status: "in_review", pipeline_state: "content_validated", schedule_origin: "person" });
    expect((await item(id)).pipeline_note).toBe("Unpublished by admin@example.com in the post editor. Approve or schedule it again to publish it.");
    const [row] = rowsOf<{ published_at: string | null }>(await db.execute(sql`select published_at from seo_editorial_calendar where id = ${id}`));
    expect(row!.published_at).toBeNull();
    expect(await stored(id)).toMatchObject({ topic: "in_progress", publication: "cancelled" });
    expect(await audits("seo.calendar.unpublished")).toMatchObject([{ target: id }]);
    // A later save of the draft changes nothing more; scheduling it again is a person's new decision.
    await posts.updatePost(ADMIN, postId, { title: "Debugging Kubernetes DNS timeouts in EKS" });
    expect(await audits("seo.calendar.unpublished")).toHaveLength(1);
    expect(await attempts(id)).toMatchObject([{ status: "published", error_type: "unpublished" }]);
    await schedule(postId);
    expect((await stored(id)).publication).toBe("scheduled");
    // It publishes again: a second published attempt, the first kept as history.
    await posts.publishDuePosts(DUE);
    expect((await post(postId)).status).toBe("published");
    expect(await attempts(id)).toMatchObject([{ status: "published", error_type: "unpublished" }, { status: "published", error_type: null }]);
    expect(await item(id)).toMatchObject({ status: "published", pipeline_state: "published" });
  });
});

describe("retries, recovery and cancellation", () => {
  it("retries a failing publish with backoff, gives up after the limit, and a person's retry publishes it", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await db.execute(sql.raw(`create or replace function fail_publish() returns trigger language plpgsql as $$ begin if new.status = 'published' then raise exception 'storage unavailable'; end if; return new; end $$`));
    await db.execute(sql.raw(`create trigger fail_publish before update on post for each row execute function fail_publish()`));
    let t = DUE;
    for (let n = 1; n <= pipeline.MAX_PUBLISH_ATTEMPTS; n++) {
      expect(await posts.publishDuePosts(t)).toEqual([]);
      const it = await item(id);
      expect(it.publish_attempts).toBe(n);
      if (n < pipeline.MAX_PUBLISH_ATTEMPTS) {
        expect(Date.parse(it.next_publish_at!)).toBe(t.getTime() + pipeline.publishBackoffMs(n));
        // Before the wait is over: nothing is tried.
        expect(await posts.publishDuePosts(plus(t, 1_000))).toEqual([]);
        expect((await item(id)).publish_attempts).toBe(n);
        t = new Date(Date.parse(it.next_publish_at!) + 1_000);
      }
    }
    expect(await item(id)).toMatchObject({ pipeline_state: "publish_failed" });
    expect((await post(postId)).status).toBe("draft");
    expect((await attempts(id)).map((a) => a.status)).toEqual(Array(pipeline.MAX_PUBLISH_ATTEMPTS).fill("failed"));
    expect(await stored(id)).toMatchObject({ publication: "failed" });

    await db.execute(sql.raw(`drop trigger fail_publish on post`));
    const now = plus(t, 60_000);
    await publication.retryPublication(id, ADMIN, { now });
    expect(await item(id)).toMatchObject({ pipeline_state: "scheduled", publish_attempts: 0 });
    expect(await posts.publishDuePosts(plus(now, pipeline.MIN_LEAD_MS + 10_000))).toEqual([postId]);
    expect((await attempts(id)).at(-1)).toMatchObject({ status: "published" });
    expect(await audits("seo.calendar.publication_retry")).toHaveLength(1);
  });

  it("an attempt publish_flow never claims is recovered, and the next one runs in the web app", async () => {
    agentTakes = true;
    const { id, postId } = await readyItem();
    await schedule(postId);
    await posts.publishDuePosts(DUE);
    const sweep = await publication.publicationSweep(plus(DUE, publication.PENDING_LEASE_MS + 60_000));
    expect(sweep.recovered).toBe(1);
    expect((await attempts(id))[0]).toMatchObject({ status: "failed", error_type: "lost" });
    expect(await posts.publishDuePosts(plus(DUE, publication.PENDING_LEASE_MS + 120_000))).toEqual([postId]);
    expect((await attempts(id))[1]).toMatchObject({ status: "published", executor: "web" });
  });

  it("a claimed attempt whose run stopped is failed after its lease and retried with backoff", async () => {
    agentTakes = true;
    const { id, postId } = await readyItem();
    await schedule(postId);
    await posts.publishDuePosts(DUE);
    const [a] = await attempts(id);
    await publication.claimPublication(a!.id, { runId: "run-1", now: DUE });
    await expect(publication.cancelPublication(id, ADMIN, "Wrong day")).rejects.toThrow(/cannot be cancelled safely/);
    const sweep = await publication.publicationSweep(plus(DUE, publication.CLAIM_LEASE_MS + 60_000));
    expect(sweep.recovered).toBe(1);
    expect((await attempts(id))[0]).toMatchObject({ status: "failed", error_type: "publish" });
    expect((await item(id)).publish_attempts).toBe(1);
    expect((await post(postId)).status).toBe("scheduled");
  });

  it("cancels an attempt that has not started: the post goes back to draft and the agent's claim fails", async () => {
    agentTakes = true;
    const { id, postId } = await readyItem();
    await schedule(postId);
    await posts.publishDuePosts(DUE);
    const [a] = await attempts(id);
    const v = await publication.cancelPublication(id, ADMIN, "Waiting for the vendor's announcement.");
    expect(v).toMatchObject({ publication: "cancelled", cancellation: { by: "admin@example.com", reason: "Waiting for the vendor's announcement." } });
    expect((await post(postId)).status).toBe("draft");
    expect(await item(id)).toMatchObject({ pipeline_state: "content_validated", schedule_origin: "person" });
    expect(await callback(a!.id, "claim", { runId: "run-1" })).toMatchObject({ status: 200, body: { claimed: false, status: "cancelled" } });
    // Scheduling it again is a person's new decision: it clears the cancellation.
    await schedule(postId);
    expect((await stored(id)).publication).toBe("scheduled");
  });
});

describe("the publication panel", () => {
  it("lists what blocks publication by requirement and offers only the allowed actions", async () => {
    const { id } = await readyItem({ validated: false });
    const view = (await publication.publicationView(id))!;
    expect(view.eligibility.eligible).toBe(false);
    expect(view.eligibility.reasons.map((r) => [r.requirement, r.code])).toEqual([
      [1, "topic_not_validated"],
      [5, "approval_missing"],
    ]);
    expect(view.actions).toMatchObject({ approve: true, validate: true, reject: true, retry: false, cancel: true, verify: false });
    expect(view.labels.states.publication.awaiting_approval).toBeTruthy();
  });
});

describe("workflow reliability (D-340)", () => {
  /** An attempt publish_flow claimed (run-1), its post scheduled and due. */
  async function claimedAttempt() {
    agentTakes = true;
    const { id, postId } = await readyItem();
    await schedule(postId);
    const t = await dueNow(postId);
    await posts.publishDuePosts(t);
    const [a] = await attempts(id);
    expect(await callback(a!.id, "claim", { runId: "run-1" })).toMatchObject({ status: 200, body: { claimed: true } });
    return { id, postId, pubId: a!.id };
  }
  /** Runs `change` once, during the eligibility check of the publish step (after its claim), as a concurrent writer would. */
  function duringPublishCheck(change: () => Promise<unknown>) {
    let done = false;
    eligibility.gates.quality = async () => {
      if (!done) {
        done = true;
        await change();
      }
      return null;
    };
  }
  const hash = async (postId: string) => rowsOf<{ h: string }>(await db.execute(sql`select editorial_content_hash(${postId}) as h`))[0]!.h;
  const approvedHash = async (id: string) => rowsOf<{ h: string | null }>(await db.execute(sql`select approved_content_hash as h from seo_editorial_calendar where id = ${id}`))[0]!.h;

  it("an edit that lands after the publish step's eligibility check is not published (finding 1, 2)", async () => {
    const { id, postId, pubId } = await claimedAttempt();
    duringPublishCheck(() => db.execute(sql`update post set body = body || ${"\n\nAn unapproved paragraph."} where id = ${postId}`));
    expect(await callback(pubId, "publish", { runId: "run-1" })).toMatchObject({ status: 409, body: { code: "approval_stale" } });
    expect((await post(postId)).status).toBe("scheduled");
    expect((await attempts(id))[0]).toMatchObject({ status: "cancelled", error_type: "ineligible" });
    expect(rowsOf(await db.execute(sql`select 1 from seo_publications where post_id = ${postId} and status = 'published'`))).toHaveLength(0);
    // A person approves what is there now; the next attempt publishes it.
    await publication.approvePublication(id, ADMIN);
    expect(await posts.publishDuePosts(plus(new Date(), 60_000))).toEqual([]);
    const next = (await attempts(id)).at(-1)!;
    expect(await callback(next.id, "claim", { runId: "run-2" })).toMatchObject({ body: { claimed: true } });
    expect(await callback(next.id, "publish", { runId: "run-2" })).toMatchObject({ status: 200, body: { status: "published" } });
  });

  it("a cancellation that lands during the publish step stops it inside the transaction", async () => {
    const { id, postId, pubId } = await claimedAttempt();
    duringPublishCheck(() => db.execute(sql`update seo_editorial_calendar set publication_cancelled_at = now(), publication_cancelled_by = 'admin' where id = ${id}`));
    expect(await callback(pubId, "publish", { runId: "run-1" })).toMatchObject({ status: 409, body: { code: "withdrawn" } });
    expect((await post(postId)).status).toBe("scheduled");
    expect((await attempts(id))[0]).toMatchObject({ status: "cancelled", error_type: "ineligible" });
  });

  it("an admin's save approves exactly what it stored, in the same transaction", async () => {
    const { id, postId } = await readyItem();
    await posts.publishPost(ADMIN, postId, { publishedAt: "2027-07-01T05:30:00.000Z" }, { approvalSource: "schedule" }, NOW);
    expect(await approvedHash(id)).toBe(await hash(postId));
    // A later edit (another person's save) is not covered by that approval.
    await db.execute(sql`update post set body = body || ${"\n\nEdited after the approval."} where id = ${postId}`);
    expect(await approvedHash(id)).not.toBe(await hash(postId));
    expect((await lc.lifecycleSnapshot(id))!.derived.publication).toBe("awaiting_approval");
  });

  it("a banned approver's approval no longer counts, and their queued request is withdrawn (finding 3)", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await db.execute(sql`update "user" set banned = true where id = 'admin'`);
    expect(await posts.publishDuePosts(DUE)).toEqual([]);
    expect((await post(postId)).status).toBe("scheduled");
    expect((await stored(id)).publication).toBe("awaiting_approval");
    // A request that waits for its checks: withdrawn once its approver is banned.
    await db.execute(sql`update seo_editorial_calendar set publish_request_by = 'admin', publish_request_by_label = 'admin@example.com', publish_request_at = now(), publish_request_mode = 'publish_now', publish_request_source = 'editor' where id = ${id}`);
    expect(await publication.publishRequestsTick(DUE)).toMatchObject({ withdrawn: 1, done: 0 });
  });

  it("a ban that lands during the publish step stops it", async () => {
    const { id, postId, pubId } = await claimedAttempt();
    duringPublishCheck(() => db.execute(sql`update "user" set banned = true where id = 'admin'`));
    expect(await callback(pubId, "publish", { runId: "run-1" })).toMatchObject({ status: 409, body: { code: "approval_stale" } });
    expect((await post(postId)).status).toBe("scheduled");
    expect((await attempts(id))[0]!.status).toBe("cancelled");
  });

  it("the run that holds a claim can ask again after a lost answer; no other run can take it (finding 4)", async () => {
    const { postId, pubId } = await claimedAttempt();
    const lease = async () => rowsOf<{ l: string }>(await db.execute(sql`select lease_until as l from seo_publications where id = ${pubId}`))[0]!.l;
    const first = Date.parse(await lease());
    const again = await publication.claimPublication(pubId, { runId: "run-1", now: new Date(first - 60_000) });
    expect(again).toMatchObject({ claimed: true, replayed: true, status: "claimed" });
    expect(Date.parse(await lease())).toBeGreaterThanOrEqual(first);
    expect(await publication.claimPublication(pubId, { runId: "run-2" })).toMatchObject({ claimed: false, status: "claimed" });
    expect(await callback(pubId, "publish", { runId: "run-2" })).toMatchObject({ status: 409, body: { code: "not_claimed" } });
    expect((await post(postId)).status).toBe("scheduled");
    // Its lease over, the same run is refused too (the sweep recovers the attempt).
    expect(await publication.claimPublication(pubId, { runId: "run-1", now: new Date(Date.parse(await lease()) + 1_000) })).toMatchObject({ claimed: false });
  });

  it("two publish callbacks at once publish once; a duplicate callback replays the result", async () => {
    const { id, postId, pubId } = await claimedAttempt();
    const [a, b] = await Promise.all([callback(pubId, "publish", { runId: "run-1" }), callback(pubId, "publish", { runId: "run-1" })]);
    expect([a, b].filter((r) => r.status === 200)).not.toHaveLength(0);
    expect((await attempts(id)).filter((x) => x.status === "published")).toHaveLength(1);
    expect(rowsOf(await db.execute(sql`select 1 from revision where entity = 'post' and entity_id = ${postId} and reason = 'scheduled-publish'`))).toHaveLength(1);
    expect(await callback(pubId, "publish", { runId: "run-1" })).toMatchObject({ status: 200, body: { replayed: true } });
  });

  it("after-publish work a run never finished is finished on a replay and by the sweep (finding 5)", async () => {
    const { id, postId, pubId } = await claimedAttempt();
    expect(await callback(pubId, "publish", { runId: "run-1" })).toMatchObject({ status: 200 });
    const done = async () => rowsOf<{ at: string | null; n: number }>(await db.execute(sql`select after_publish_at as at, after_publish_attempts as n from seo_publications where id = ${pubId}`))[0]!;
    expect((await done()).at).not.toBeNull();
    // As if the run died right after the commit: the calendar item never followed.
    await db.execute(sql`update seo_publications set after_publish_at = null where id = ${pubId}`);
    await db.execute(sql`update seo_editorial_calendar set status = 'scheduled', publication_url = null where id = ${id}`);
    expect(await callback(pubId, "publish", { runId: "run-1" })).toMatchObject({ status: 200, body: { replayed: true } });
    expect(await item(id)).toMatchObject({ status: "published", publication_url: expect.stringContaining("jithendar.com") });
    expect((await done()).at).not.toBeNull();
    // No retry at all: the sweep finishes it once the run's grace is over, and only once.
    await db.execute(sql`update seo_publications set after_publish_at = null, published_at = now() - interval '10 minutes' where id = ${pubId}`);
    await db.execute(sql`update seo_editorial_calendar set status = 'scheduled', publication_url = null where id = ${id}`);
    expect((await publication.publicationSweep(new Date())).recovered).toBeGreaterThanOrEqual(1);
    expect(await item(id)).toMatchObject({ status: "published" });
    expect((await done()).at).not.toBeNull();
    const before = (await done()).n;
    await publication.publicationSweep(new Date());
    expect((await done()).n).toBe(before);
    expect((await post(postId)).status).toBe("published");
  });

  it("a database failure inside the publish transaction publishes nothing; the retry publishes once", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    await db.execute(sql.raw(`create or replace function fail_revision() returns trigger language plpgsql as $$ begin if new.reason = 'scheduled-publish' then raise exception 'connection reset'; end if; return new; end $$`));
    await db.execute(sql.raw(`create trigger fail_revision before insert on revision for each row execute function fail_revision()`));
    expect(await posts.publishDuePosts(DUE)).toEqual([]);
    expect((await post(postId)).status).toBe("scheduled");
    expect((await attempts(id))[0]).toMatchObject({ status: "failed", error_type: "publish" });
    await db.execute(sql.raw(`drop trigger fail_revision on revision`));
    const next = new Date(Date.parse((await item(id)).next_publish_at!) + 1_000);
    expect(await posts.publishDuePosts(next)).toEqual([postId]);
    expect((await attempts(id)).filter((x) => x.status === "published")).toHaveLength(1);
  });

  it("a retry after a successful publication never publishes twice", async () => {
    const { id, postId } = await readyItem();
    await schedule(postId);
    expect(await posts.publishDuePosts(DUE)).toEqual([postId]);
    const pub = (await attempts(id))[0]!;
    expect(await publication.publishClaimed(pub.id)).toMatchObject({ replayed: true });
    await expect(publication.retryPublication(id, ADMIN)).rejects.toThrow();
    expect(await posts.publishDuePosts(plus(DUE, 3_600_000))).toEqual([]);
    expect((await attempts(id)).filter((x) => x.status === "published")).toHaveLength(1);
  });
});
