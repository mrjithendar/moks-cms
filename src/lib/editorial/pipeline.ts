import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { site } from "@/config/site";
import { audit } from "../audit";
import { log } from "../log";
import { recordEditorialTransition } from "../metrics";
import { publishPost, updatePost, PostError, type Actor } from "../posts";
import { OUTLINE_MARKER } from "../seo-intel/calendar";
import { syncCalendarStatus } from "./calendar-status";
import { GIT_DRAFT_KIND, isGitItem } from "./git-import";
import { gitSelfApproved } from "./governance";
import { blockingFlag } from "./draft-flags";
import { contentIssues, publicationEligibility, reasonsLine } from "./eligibility";
import { syncLifecycle, syncOpenLifecycles } from "./lifecycle";
import { IMAGES_HELD_NOTE, workHalted } from "./policy";
import { getEditorialSettings, type EditorialSettings } from "./settings";
import { conflictAt, findSlot, type SlotRules } from "./slots";
import { validTimeZone, zonedParts, zonedToUtc } from "./zoned";

/**
 * The editorial pipeline (D-148). Every calendar item carries a state:
 *
 *   topic_selected → calendar_created → article_research → article_drafted → images_generated → content_validated
 *     → scheduled → published
 *   with the quality gate on (D-180, quality/): images_generated → ready_for_review → (a person approves) → content_validated
 *   failures: research_failed, generation_failed, image_generation_failed, validation_failed, publish_failed, cancelled
 *
 * Writing and images run in the SEO agent's flow pods (content_research_agent_flow, draft_topic_flow, add_images_to_draft_flow, image_generation_flow); this module only
 * moves items between states, short database work the web app's worker tick can do. What happens after
 * `content_validated` is the admin's publishing policy (settings.ts): nothing schedules itself unless the admin chose
 * "Fully automated publishing", and the emergency pause stops that too.
 *
 * `schedule_origin` says who controls an item's schedule: null (nobody yet: automation may schedule it), "automation"
 * (the policy scheduled it), "person" (a person scheduled or unscheduled it: automation leaves it alone).
 */
export const PIPELINE_STATES = [
  "topic_selected",
  "calendar_created",
  "article_research",
  "article_drafted",
  "images_generated",
  "ready_for_review",
  "content_validated",
  "scheduled",
  "published",
  "research_failed",
  "generation_failed",
  "image_generation_failed",
  "validation_failed",
  "publish_failed",
  "cancelled",
] as const;
export type PipelineState = (typeof PIPELINE_STATES)[number];

/**
 * States an item can still move out of by automation. Published and cancelled are ends: only a person's own action
 * (unpublish, schedule again) leaves them, so an automated step that finishes late never moves such an item back (D-340).
 */
export const OPEN_STATES: PipelineState[] = PIPELINE_STATES.filter((s) => s !== "published" && s !== "cancelled");

export const FAILED_STATES: ReadonlySet<PipelineState> = new Set(["research_failed", "generation_failed", "image_generation_failed", "validation_failed", "publish_failed"]);

export const STATE_LABELS: Record<PipelineState, string> = {
  topic_selected: "Topic selected",
  calendar_created: "Planned",
  article_research: "Researching and writing",
  article_drafted: "Drafted, images pending",
  images_generated: "Images ready, checking",
  ready_for_review: "Ready for review",
  content_validated: "Validated",
  scheduled: "Scheduled",
  published: "Published",
  research_failed: "Research failed",
  generation_failed: "Writing failed",
  image_generation_failed: "Image failed",
  validation_failed: "Validation failed",
  publish_failed: "Publishing failed",
  cancelled: "Cancelled",
};

/** Who records automatic changes in the history and the audit log. */
export const AUTOMATION = "editorial-automation";

/** A scheduled time must be at least this far ahead, so it never means "publish now" (same as calendar-schedule.ts). */
export const MIN_LEAD_MS = 2 * 60_000;
/** The time of day used when an item has a date but no time and no publishing times are set (calendar-schedule.ts). */
export const DEFAULT_TIME = "09:00";
/** Publishing a post failed (a database error, not a check): retried this many times, waiting longer each time. */
export const MAX_PUBLISH_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 60_000;
/** Items moved per tick at most, so one tick stays short (the next tick takes the rest). */
const TICK_BATCH = 20;

/** The editorial time zone: the site's (site.json `timeZone`), Asia/Kolkata when it is missing or unknown. */
export function editorialTimeZone(): string {
  return validTimeZone(site.timeZone) ?? "Asia/Kolkata";
}

/** The instant an item with this date and optional time publishes, in the editorial time zone. */
export function publishAtOf(date: string, time: string | null, tz = editorialTimeZone()): Date {
  return zonedToUtc(date, time ?? DEFAULT_TIME, tz);
}

/** News and trend items are time-sensitive: written at once, scheduled first, allowed to move evergreen items. */
export function isTimeSensitive(brief: Record<string, unknown> | null | undefined): boolean {
  const b = brief ?? {};
  return b.intent === "news" || b.collection === "news" || b.source === "news" || b.source === "x";
}

export function slotRules(settings: EditorialSettings, tz = editorialTimeZone()): SlotRules {
  return { tz, perDay: settings.limits.perDay, perWeek: settings.limits.perWeek, minGapMinutes: settings.limits.minGapMinutes, times: settings.times };
}

/** Backoff after `attempts` failed publish attempts: 1, 2, 4, 8 minutes. */
export const publishBackoffMs = (attempts: number) => BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1);

/**
 * `requireApproval`: the editorial setting, read beforehand by a caller that moves items inside a transaction (the
 * lifecycle sync would otherwise read it on a second connection while the transaction holds the first).
 */
type MoveOpts = { note?: string | null; actor: string; detail?: Record<string, unknown>; from?: readonly PipelineState[]; db?: Db; requireApproval?: boolean };

/** The stored status follows the pipeline state (D-188, calendar-status.ts); never fails the move. */
const followStatus = (db: Db, id: string) =>
  syncCalendarStatus(db, sql`c.id = ${id}`).catch((err) => log.warn("editorial status not updated", { operation: "editorial_status", err }));

/**
 * Move an item to `state` and record the change in its history. With `from`, only when the item is in one of those
 * states (returns false otherwise). Moving to the state it is already in only updates the note (no history row).
 * Either way the stored `status` is corrected when it contradicts the state (D-188).
 */
export async function moveTo(id: string, state: PipelineState, opts: MoveOpts): Promise<boolean> {
  const db = opts.db ?? (await getDb());
  const [cur] = rowsOf<{ pipeline_state: PipelineState; pipeline_note: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`));
  if (!cur) return false;
  if (opts.from && !opts.from.includes(cur.pipeline_state)) return false;
  const note = opts.note === undefined ? null : opts.note;
  if (cur.pipeline_state === state) {
    if ((cur.pipeline_note ?? null) !== note) await db.execute(sql`update seo_editorial_calendar set pipeline_note = ${note} where id = ${id} and pipeline_state = ${state}`);
    await followStatus(db, id);
    return true;
  }
  // Phase 02 (G-RUN-4): the compare-and-set move and its history row are one statement, so they commit together: a
  // move is never left without its history row (or a history row without its move) when the second write fails.
  const moved = rowsOf<{ calendar_id: string }>(
    await db.execute(sql`
      with moved as (
        update seo_editorial_calendar set pipeline_state = ${state}, pipeline_note = ${note}, pipeline_at = now(), updated_at = now()
        where id = ${id} and pipeline_state = ${cur.pipeline_state} returning id)
      insert into seo_calendar_events (calendar_id, state, from_state, note, actor, detail)
      select id, ${state}, ${cur.pipeline_state}, ${note}, ${opts.actor}, ${JSON.stringify(opts.detail ?? {})}::jsonb from moved
      returning calendar_id`),
  );
  if (!moved.length) return false; // another replica moved it first
  await followStatus(db, id);
  log.info("editorial pipeline", { operation: "editorial_state", outcome: state });
  recordEditorialTransition(state);
  // The five lifecycle fields follow (D-181, lifecycle.ts); never fails the move.
  await syncLifecycle([id], { actor: opts.actor, reason: note, detail: { pipeline: state, ...(opts.detail ?? {}) }, db, requireApproval: opts.requireApproval }).catch((err) => log.warn("editorial lifecycle not updated", { operation: "editorial_lifecycle", err }));
  return true;
}

/** The note of an item without changing its state (e.g. "waiting for images"). */
async function noteOn(db: Db, id: string, note: string | null) {
  await db.execute(sql`update seo_editorial_calendar set pipeline_note = ${note} where id = ${id} and pipeline_note is distinct from ${note}`);
}

export type CalendarEvent = { id: number; state: PipelineState; fromState: PipelineState | null; note: string | null; actor: string; detail: Record<string, unknown>; at: string };

/** An item's history, newest first. */
export async function listEvents(id: string, limit = 50): Promise<CalendarEvent[]> {
  const db = await getDb();
  const rows = rowsOf<{ id: string; state: PipelineState; from_state: PipelineState | null; note: string | null; actor: string; detail: unknown; at: string }>(
    await db.execute(sql`select id, state, from_state, note, actor, detail, at from seo_calendar_events where calendar_id = ${id} order by at desc, id desc limit ${limit}`),
  );
  return rows.map((r) => ({ id: Number(r.id), state: r.state, fromState: r.from_state, note: r.note, actor: r.actor, detail: (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail) as Record<string, unknown>, at: new Date(r.at).toISOString() }));
}

/**
 * The user automatic writes are made as: the item's owner or the post's author when they are staff, else the first
 * admin. Labelled "editorial-automation" in the audit log, so automatic changes are told apart from people's.
 */
export async function automationActor(db: Db, preferIds: (string | null | undefined)[] = []): Promise<Actor> {
  for (const id of preferIds.filter((x): x is string => typeof x === "string" && x.length > 0)) {
    const [u] = rowsOf<{ id: string }>(await db.execute(sql`select id from "user" where id = ${id} and role in ('admin', 'author')`));
    if (u) return { id: u.id, role: "admin", label: AUTOMATION };
  }
  const [admin] = rowsOf<{ id: string }>(await db.execute(sql`select id from "user" where role = 'admin' order by created_at limit 1`));
  if (!admin) throw new Error("No admin user exists to act for the editorial automation.");
  return { id: admin.id, role: "admin", label: AUTOMATION };
}

/**
 * Planned times of dated calendar entries whose post is not scheduled or published yet (those count through their post),
 * around `from`: topic scheduling (D-178, `calendarTaken`) gives each new entry a time no other entry has planned.
 */
async function calendarTimes(db: Db, from: Date, settings: EditorialSettings, tz = editorialTimeZone()): Promise<Date[]> {
  const rows = rowsOf<{ target_date: string; target_time: string | null }>(
    await db.execute(sql`
      select c.target_date::text as target_date, c.target_time::text as target_time from seo_editorial_calendar c
      left join post p on p.id = c.post_id and p.deleted_at is null
      where c.status not in ('dropped', 'published') and c.target_date is not null and c.target_date >= ${new Date(from.getTime() - 8 * 86_400_000).toISOString().slice(0, 10)}::date
        and (p.id is null or p.status not in ('scheduled', 'published'))`),
  );
  const first = [...settings.times].sort()[0] ?? DEFAULT_TIME;
  return rows.map((r) => zonedToUtc(String(r.target_date).slice(0, 10), r.target_time ? String(r.target_time).slice(0, 5) : first, tz));
}

/** Publication times already taken around `from` (scheduled and published posts), except `exceptPostId`. */
async function takenTimes(db: Db, from: Date, exceptPostId: string | null): Promise<Date[]> {
  const rows = rowsOf<{ at: string }>(
    await db.execute(sql`
      select published_at as at from post
      where deleted_at is null and status in ('scheduled', 'published') and published_at is not null
        and published_at >= ${new Date(from.getTime() - 8 * 86_400_000).toISOString()}
        and (${exceptPostId}::uuid is null or id <> ${exceptPostId}::uuid)`),
  );
  return rows.map((r) => new Date(r.at));
}

/**
 * The earliest time the item may publish: its planned date and time when set (the first publishing time of that day
 * when it has no time and publishing times are set), never sooner than MIN_LEAD_MS from now.
 */
export function earliestFor(item: { target_date: string | null; target_time: string | null }, settings: EditorialSettings, now: Date, tz = editorialTimeZone()): Date {
  const floor = new Date(now.getTime() + MIN_LEAD_MS);
  if (!item.target_date) return floor;
  const day = String(item.target_date).slice(0, 10);
  const time = item.target_time ? String(item.target_time).slice(0, 5) : ([...settings.times].sort()[0] ?? DEFAULT_TIME);
  const planned = zonedToUtc(day, time, tz);
  return planned.getTime() > floor.getTime() ? planned : floor;
}

/**
 * A slot for an item under the admin's limits (no item is moved), or null when none fits within the horizon. With a
 * `category` (Topic ranking → spread categories), days that already have an entry or a post of that category are
 * avoided when another day fits.
 */
export async function proposeSlot(settings: EditorialSettings, earliest: Date, exceptPostId: string | null = null, db?: Db, opts: { category?: string; calendarTaken?: boolean } = {}): Promise<Date | null> {
  db ??= await getDb();
  const taken = [...(await takenTimes(db, earliest, exceptPostId)), ...(opts.calendarTaken ? await calendarTimes(db, earliest, settings) : [])];
  const rules = slotRules(settings);
  if (opts.category) {
    const tz = editorialTimeZone();
    const days = new Set(
      rowsOf<{ d: string }>(
        await db.execute(sql`
          select target_date::text as d from seo_editorial_calendar where category = ${opts.category} and status <> 'dropped' and target_date is not null
          union select (published_at at time zone ${tz})::date::text from post where category = ${opts.category} and deleted_at is null and status in ('scheduled', 'published') and published_at >= ${new Date(earliest.getTime() - 86_400_000).toISOString()}`),
      ).map((r) => r.d),
    );
    const spread = findSlot(earliest, taken, { ...rules, dayBlocked: (d) => days.has(d) });
    if (spread) return spread;
  }
  return findSlot(earliest, taken, rules);
}

/**
 * KAN-166 (D-387): how many publication slots are free from `from` for `days` days under the admin's limits (each slot
 * found counts as taken for the next), at most `max`. null when no limit is set at all (any time fits: not a signal).
 * Read only.
 */
export async function freeSlotCount(settings: EditorialSettings, from: Date, days: number, max: number, db?: Db): Promise<number | null> {
  const rules = slotRules(settings);
  if (rules.perDay === null && rules.perWeek === null && rules.minGapMinutes === null && !rules.times.length) return null;
  db ??= await getDb();
  const taken = [...(await takenTimes(db, from, null)), ...(await calendarTimes(db, from, settings))];
  const end = from.getTime() + days * 86_400_000;
  let n = 0;
  let at: Date | null = from;
  while (n < max && at) {
    at = findSlot(at, taken, rules, days);
    if (!at || at.getTime() > end) break;
    taken.push(at);
    n++;
  }
  return n;
}

type ReadyRow = {
  id: string;
  title: string;
  pipeline_state: PipelineState;
  pipeline_at: string;
  post_id: string;
  target_date: string | null;
  target_time: string | null;
  brief: Record<string, unknown> | null;
  owner_id: string | null;
  schedule_origin: string | null;
  priority_score: number;
  post_status: string;
  post_author: string;
  post_saved_at: string;
  /** The post was saved after the item last changed state (a person's correction). */
  changed: boolean;
  /** A person approved a quality check run of this item (D-180). */
  quality_approved: boolean;
  featured: boolean;
  outline: boolean;
  generating: boolean;
  agent_errors: number;
};

const readySelect = () => sql`
  select c.id, c.title, c.pipeline_state, c.pipeline_at, c.post_id, c.target_date::text as target_date, c.target_time::text as target_time, c.brief, c.owner_id,
    c.schedule_origin, c.priority_score, p.status as post_status, p.author_id as post_author, p.saved_at as post_saved_at,
    (p.saved_at > c.pipeline_at) as changed, (p.featured_image is not null) as featured, (ltrim(p.body) like ${`${OUTLINE_MARKER}%`}) as outline,
    exists (select 1 from seo_drafts d where d.calendar_id = c.id and d.status = 'generating') as generating,
    exists (select 1 from seo_quality_runs q where q.calendar_id = c.id and q.post_id = c.post_id and q.approved_at is not null) as quality_approved,
    coalesce((select count(*)::int from seo_drafts d, jsonb_array_elements(d.flags) f
      where d.id = (select id from seo_drafts where calendar_id = c.id and kind in ('new_article', 'git_import') order by created_at desc limit 1)
        and ${blockingFlag}), 0) as agent_errors
  from seo_editorial_calendar c join post p on p.id = c.post_id and p.deleted_at is null`;

/**
 * Images: the owner's article images and infographics are requested once (images.ts) and inserted as they finish;
 * done when the post has its cover and no image job for it is still running. Only the cover is required.
 */
/**
 * `start: false` (paused with "also stop writing and images", D-184): no image job is started, but images that are done
 * are placed and an item that has its cover (one a person added, say) moves on.
 */
async function checkImages(db: Db, item: ReadyRow, actor: () => Promise<Actor>, opts: { start: boolean } = { start: true }): Promise<void> {
  const [topic] = rowsOf<{ id: string; fresh: boolean }>(
    // A draft written from research (D-179), or the row a Git article's images are recorded against (D-199).
    await db.execute(sql`select id, updated_at > now() - make_interval(secs => ${IMAGES_FLOW_GRACE_MS / 1000}) as fresh from seo_drafts
      where calendar_id = ${item.id} and ((kind = 'new_article' and research_id is not null) or kind = ${GIT_DRAFT_KIND})
      and id = (select id from seo_drafts where calendar_id = ${item.id} and kind in ('new_article', ${GIT_DRAFT_KIND}) order by created_at desc limit 1)`),
  );
  if (topic) return checkDraftImages(db, item, topic, { start: opts.start });
  const { requestPipelineImages, settlePipelineImages, imagesNote } = await import("./images");
  if (!Array.isArray(item.brief?.images) && opts.start) {
    const requested = await requestPipelineImages(db, item, await actor());
    if (requested.length) item = { ...item, brief: { ...(item.brief ?? {}), images: requested } };
  }
  const settled = await settlePipelineImages(db, item, await actor());
  const [jobs] = rowsOf<{ active: number; failed_featured: string | null; any_featured: boolean }>(
    await db.execute(sql`
      select count(*) filter (where status in ('pending', 'queued', 'running', 'reviewing'))::int as active,
        (select coalesce(error_message, status) from media_generation_job where post_id = ${item.post_id} and purpose = 'featured' order by created_at desc limit 1) as failed_featured,
        bool_or(purpose = 'featured') as any_featured
      from media_generation_job where post_id = ${item.post_id}`),
  );
  const active = Math.max(Number(jobs?.active ?? 0), settled.pending);
  if (active > 0) return noteOn(db, item.id, `Waiting for ${active} image job${active === 1 ? "" : "s"}.`);
  const [cover] = rowsOf<{ featured: boolean }>(await db.execute(sql`select (featured_image is not null) as featured from post where id = ${item.post_id}`));
  if (cover?.featured ?? item.featured) {
    await moveTo(item.id, "images_generated", { actor: AUTOMATION, db, from: OPEN_STATES, note: imagesNote(settled), detail: settled.images.length ? { images: settled.images.map((i) => ({ kind: i.kind, section: i.target.heading, status: i.status, mediaId: i.mediaId ?? null })) } : undefined });
    return;
  }
  const last = jobs?.failed_featured ?? null;
  if (jobs?.any_featured && last && !["completed"].includes(last)) {
    await moveTo(item.id, "image_generation_failed", { actor: AUTOMATION, db, from: OPEN_STATES, note: `The cover image could not be generated: ${last}`.slice(0, 500) });
    return;
  }
  if (jobs?.any_featured) {
    // The cover job finished but kept no image (nothing attached): treat as a failure a person can retry.
    await moveTo(item.id, "image_generation_failed", { actor: AUTOMATION, db, from: OPEN_STATES, note: "The cover image job finished without a kept image." });
    return;
  }
  // No cover job yet (a draft from before D-148, one written into a post by hand, or one handed off while images were held).
  if (!opts.start) return noteOn(db, item.id, IMAGES_HELD_NOTE);
  try {
    const [{ createJob }, { defaultPrompt, simpleRequest }] = await Promise.all([import("../media-gen/jobs"), import("../media-gen/simple")]);
    const [post] = rowsOf<{ title: string; description: string }>(await db.execute(sql`select title, description from post where id = ${item.post_id}`));
    await createJob({ kind: "person", actor: await actor() }, simpleRequest(defaultPrompt(post?.title ?? item.title, post?.description ?? ""), null, { purpose: "featured", postId: item.post_id }), { sitePrompt: true });
    await noteOn(db, item.id, "Cover image requested.");
  } catch (err) {
    await moveTo(item.id, "image_generation_failed", { actor: AUTOMATION, db, from: OPEN_STATES, note: `The cover image could not be requested: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500) });
  }
}

/** How long a draft waits for add_images_to_draft_flow to start before the tick plans its images itself. */
export const IMAGES_FLOW_GRACE_MS = 10 * 60_000;

/**
 * Images of a draft written by draft_topic_flow (D-179): add_images_to_draft_flow plans them (seo_draft_images) and
 * the tick follows them here. When that flow ended without planning (failed, timed out, cancelled) or never started
 * within IMAGES_FLOW_GRACE_MS, the tick plans them itself, so a draft never waits for ever. Done when nothing is still
 * being made and the post has its cover; only the cover is required.
 * `start: false` (D-184 pause with "also stop writing and images"): nothing is planned or started; finished images are
 * still placed, and the item moves on once nothing is being made and it has a cover (one a person added, say).
 */
async function checkDraftImages(db: Db, item: Pick<ReadyRow, "id" | "post_id">, draft: { id: string; fresh: boolean }, opts: { start?: boolean } = {}): Promise<void> {
  const start = opts.start ?? true;
  const { draftImagesNote, listDraftImages, planDraftImages, settleDraftImages } = await import("./draft-images");
  // An article pushed from Git: its marked commands run in the lab before its images are placed (D-201).
  const lab = await (await import("./git-import")).gitLabWait(db, draft.id, IMAGES_FLOW_GRACE_MS);
  if (lab) return noteOn(db, item.id, lab);
  if (!(await listDraftImages(item.id, draft.id, db)).length) {
    const [cover] = rowsOf<{ featured: boolean }>(await db.execute(sql`select (featured_image is not null) as featured from post where id = ${item.post_id}`));
    if (!start && !cover?.featured) return noteOn(db, item.id, IMAGES_HELD_NOTE);
    if (start) {
      const [run] = rowsOf<{ status: string; run_id: string }>(
        await db.execute(sql`select status, run_id::text from seo_flow_runs where flow_name = 'add_images_to_draft_flow' and (draft_id = ${draft.id}::uuid or inputs->>'draft_id' = ${draft.id}) order by started_at desc limit 1`),
      );
      const waiting = run ? ["queued", "running", "retrying"].includes(run.status) : draft.fresh;
      if (waiting) return noteOn(db, item.id, "Waiting for add_images_to_draft_flow.");
      await planDraftImages(item.id, { draftId: draft.id, runId: run?.run_id ?? null, db });
    }
  }
  const settled = await settleDraftImages(item.id, { draftId: draft.id, db, start });
  if (settled.pending > 0) {
    if (!start && settled.pending === settled.waiting) return noteOn(db, item.id, IMAGES_HELD_NOTE);
    return noteOn(db, item.id, `Waiting for ${settled.pending} image${settled.pending === 1 ? "" : "s"}.`);
  }
  const [cover] = rowsOf<{ featured: boolean }>(await db.execute(sql`select (featured_image is not null) as featured from post where id = ${item.post_id}`));
  const detail = { draftId: draft.id, images: settled.images.map((i) => ({ id: i.id, assetType: i.assetType, position: i.position, status: i.status, mediaId: i.mediaId })) };
  if (cover?.featured) {
    await moveTo(item.id, "images_generated", { actor: AUTOMATION, db, from: OPEN_STATES, note: draftImagesNote(settled.images), detail });
    return;
  }
  const featured = settled.images.find((i) => i.assetType === "featured_image");
  await moveTo(item.id, "image_generation_failed", { actor: AUTOMATION, db, from: OPEN_STATES, note: `The cover image could not be generated: ${featured?.note ?? "no cover was planned"}`.slice(0, 500), detail });
}

/** Content: the same checks as publishing, no fact-check errors and no outline left (eligibility.ts contentIssues, also run before publishing). */
async function validate(db: Db, item: ReadyRow): Promise<void> {
  const issues = await contentIssues(db, item.post_id, item.id);
  if (issues.length) await moveTo(item.id, "validation_failed", { actor: AUTOMATION, db, from: OPEN_STATES, note: issues.join(" · ").slice(0, 1000), detail: { issues: issues.slice(0, 20) } });
  else await moveTo(item.id, "content_validated", { actor: AUTOMATION, db, from: OPEN_STATES, note: null });
}

/**
 * The quality gate (D-180), when it is on, replaces validate(): a check run of the post as it is now (the rules at once,
 * the Visual Auditor and the Editorial Quality Reviewer in the SEO agent). Every mandatory check passed → "Ready for
 * review", where a person approves it; anything failed or unverified → "Validation failed" with the reasons. A person's
 * correction (an edit of the post) brings a failed item back here and checks it again.
 */
async function qualityStep(db: Db, item: ReadyRow): Promise<void> {
  const [{ latestRun, runChecks }, service, { readinessOf }] = await Promise.all([import("./quality/store"), import("./quality/service"), import("./quality/checks")]);
  const hashes = await service.currentHashes(db, item.post_id);
  if (!hashes) return;
  let run = await latestRun(db, { calendarId: item.id });
  const usable = run && run.postId === item.post_id && hashes.includes(run.contentHash) && run.status !== "cancelled";
  if (!run || !usable) {
    run = await service.startQualityRun({ postId: item.post_id, calendarId: item.id }, { trigger: item.pipeline_state === "validation_failed" ? "edit" : "pipeline", actor: { label: AUTOMATION }, db });
  } else if (run.status === "running") {
    run = await service.pollRun(db, run);
  }
  if (run.status === "running") {
    const waiting = run.pending.map((p) => (p === "visual" ? "the visual audit" : "the editorial review")).join(" and ");
    return noteOn(db, item.id, `Checking quality: waiting for ${waiting}.`);
  }
  const checks = await runChecks(db, run.id);
  const { readiness, failures } = readinessOf(checks, run.version);
  if (readiness === "ready_for_review") {
    const warnings = checks.filter((c) => c.status === "warning").length;
    if (gitSelfApproved(item.brief)) {
      // D-223: an article pushed from Git with publish rights needs no approval: its author wrote it and pushed it to
      // be published. It goes on to be scheduled. A posts:draft key's push waits for a person (D-354, G-SEC-1).
      await moveTo(item.id, "content_validated", {
        actor: AUTOMATION,
        db,
        from: ["images_generated", "validation_failed"],
        note: `Every mandatory check passed${warnings ? ` (${warnings} warning${warnings === 1 ? "" : "s"})` : ""}. Pushed from Git: no approval needed, it is scheduled in the next free slot.`,
        detail: { qualityRunId: run.id, summary: run.summary },
      });
      return;
    }
    await moveTo(item.id, "ready_for_review", {
      actor: AUTOMATION,
      db,
      from: ["images_generated", "validation_failed"],
      note: `Every mandatory check passed${warnings ? ` (${warnings} warning${warnings === 1 ? "" : "s"})` : ""}. A person reviews and approves it.`,
      detail: { qualityRunId: run.id, summary: run.summary },
    });
    return;
  }
  const lines = failures.map((f) => `${f.label}: ${f.explanation}`);
  await moveTo(item.id, "validation_failed", {
    actor: AUTOMATION,
    db,
    from: ["images_generated", "validation_failed"],
    note: lines.join(" · ").slice(0, 1000),
    detail: { qualityRunId: run.id, failures: failures.slice(0, 30).map((f) => ({ checkId: f.checkId, status: f.status, explanation: f.explanation.slice(0, 300) })) },
  });
}

/**
 * An item waiting for a person's review: nothing moves it on but an approval (quality/approve.ts). An edit of the post
 * sends it back to be checked again; with the gate switched off it goes through the D-148 validation instead.
 */
async function awaitReview(db: Db, item: ReadyRow, qualityOn: boolean): Promise<void> {
  if (!qualityOn) {
    await moveTo(item.id, "images_generated", { actor: AUTOMATION, db, from: ["ready_for_review"], note: "The quality gate was switched off: validating as before." });
    return;
  }
  if (item.changed) await moveTo(item.id, "images_generated", { actor: AUTOMATION, db, from: ["ready_for_review"], note: "Changed while waiting for review: checking it again." });
}

/**
 * Schedule a validated item under the policy "auto": the earliest slot the limits allow. Time-sensitive news that
 * finds its slot taken by evergreen items automation scheduled moves the earliest such item to its next free slot.
 */
async function scheduleAutomatically(db: Db, item: ReadyRow, settings: EditorialSettings, now: Date, actor: Actor): Promise<void> {
  const tz = editorialTimeZone();
  const rules = slotRules(settings, tz);
  const earliest = earliestFor(item, settings, now, tz);
  const taken = await takenTimes(db, earliest, item.post_id);
  let when = findSlot(earliest, taken, rules);
  let moved: { id: string; to: Date | null } | null = null;
  if (isTimeSensitive(item.brief) && (!when || when.getTime() - earliest.getTime() > 60_000)) {
    moved = await makeRoomForNews(db, item, earliest, when, taken, rules, now, actor);
    if (moved) when = (await takenAfterMove(db, item, earliest, rules)) ?? when;
  }
  if (!when) return noteOn(db, item.id, `No free publication slot within the limits for the next 90 days.`);
  try {
    await publishPost(actor, item.post_id, { publishedAt: when.toISOString() }, {}, now);
  } catch (e) {
    if (e instanceof PostError) {
      await moveTo(item.id, "validation_failed", { actor: AUTOMATION, db, from: OPEN_STATES, note: `Not scheduled: ${[e.message, ...(e.issues ?? [])].join(" · ")}`.slice(0, 1000) });
      return;
    }
    throw e;
  }
  const local = zonedParts(when, tz);
  // Phase 02 (G-RUN-4): the planned time is written only while the item is still open, and when the item was closed
  // (cancelled, dropped or published) between the eligibility check and here, the post this tick just scheduled is
  // taken back, so a closed item never keeps a scheduled post.
  await db.execute(sql`
    update seo_editorial_calendar set target_date = ${local.date}::date, target_time = ${local.time}::time, schedule_origin = 'automation',
      scheduled_by = null, schedule_note = null, publish_attempts = 0, next_publish_at = null, last_publish_error = null, updated_at = now()
    where id = ${item.id} and pipeline_state = any(${`{${OPEN_STATES.join(",")}}`}::text[]) and status <> 'dropped'`);
  const ok = await moveTo(item.id, "scheduled", { actor: AUTOMATION, db, from: OPEN_STATES, note: null, detail: { publishAt: when.toISOString(), ...(moved ? { movedItem: moved.id } : {}) } });
  if (!ok || (await itemClosed(db, item.id))) {
    await takeBackSchedule(db, actor, item, when);
    return;
  }
  await audit({ id: null, label: AUTOMATION }, "seo.calendar.auto_schedule", item.id, { postId: item.post_id, publishAt: when.toISOString(), policy: "auto", ...(moved ? { movedItem: moved.id, movedTo: moved.to?.toISOString() ?? null } : {}) });
}

/** True when the item is gone, dropped, cancelled or published: nothing may be scheduled for it. */
async function itemClosed(db: Db, id: string): Promise<boolean> {
  const [r] = rowsOf<{ pipeline_state: PipelineState; status: string }>(await db.execute(sql`select pipeline_state, status from seo_editorial_calendar where id = ${id}`));
  return !r || r.status === "dropped" || !OPEN_STATES.includes(r.pipeline_state);
}

/**
 * Undo this tick's scheduling of a post whose calendar item was closed meanwhile: back to a draft, only while the post
 * is still scheduled at the time this tick gave it (a person's or another replica's later change is kept).
 */
async function takeBackSchedule(db: Db, actor: Actor, item: ReadyRow, when: Date): Promise<void> {
  const [p] = rowsOf<{ status: string; published_at: string | null }>(await db.execute(sql`select status, published_at from post where id = ${item.post_id} and deleted_at is null`));
  if (!p || p.status !== "scheduled" || !p.published_at || new Date(p.published_at).getTime() !== when.getTime()) return;
  try {
    await updatePost(actor, item.post_id, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
    log.warn("editorial item closed while it was scheduled: post back to draft", { operation: "editorial_schedule", outcome: "taken_back" });
    await audit({ id: null, label: AUTOMATION }, "seo.calendar.auto_schedule_undone", item.id, { postId: item.post_id, publishAt: when.toISOString() });
  } catch (err) {
    log.warn("editorial item closed while it was scheduled: post not taken back", { operation: "editorial_schedule", err });
  }
}

/** After moving an evergreen item, the slot the news item gets (recomputed against the new taken times). */
async function takenAfterMove(db: Db, item: ReadyRow, earliest: Date, rules: SlotRules): Promise<Date | null> {
  return findSlot(earliest, await takenTimes(db, earliest, item.post_id), rules);
}

/**
 * Time-sensitive news first: the earliest evergreen item automation scheduled in [earliest, slot) whose time the news
 * item could take is moved to its own next free slot (or back to unscheduled when it has none). Items a person
 * scheduled are never moved. Returns the moved item, or null when none could be moved.
 */
async function makeRoomForNews(db: Db, item: ReadyRow, earliest: Date, slot: Date | null, taken: Date[], rules: SlotRules, now: Date, actor: Actor) {
  const until = slot ?? new Date(earliest.getTime() + 90 * 86_400_000);
  const candidates = rowsOf<{ id: string; post_id: string; at: string; brief: Record<string, unknown> | null }>(
    await db.execute(sql`
      select c.id, c.post_id, p.published_at as at, c.brief from seo_editorial_calendar c join post p on p.id = c.post_id and p.deleted_at is null
      where c.schedule_origin = 'automation' and c.pipeline_state = 'scheduled' and p.status = 'scheduled'
        and p.published_at >= ${earliest.toISOString()} and p.published_at < ${until.toISOString()} and c.id <> ${item.id}
      order by p.published_at asc, c.priority_score asc limit 20`),
  );
  for (const c of candidates) {
    if (isTimeSensitive(c.brief)) continue;
    const at = new Date(c.at);
    const others = taken.filter((t) => t.getTime() !== at.getTime());
    if (conflictAt(at, others, rules)) continue;
    // Its old time now belongs to the news item, so the search starts there and keeps its time of day.
    const next = findSlot(at, [...others, at], rules);
    try {
      if (next) await publishPost(actor, c.post_id, { publishedAt: next.toISOString() }, {}, now);
      else await updatePost(actor, c.post_id, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
    } catch (err) {
      log.warn("could not move an evergreen item for news", { operation: "editorial_bump", err });
      continue;
    }
    if (next) {
      const local = zonedParts(next, rules.tz);
      await db.execute(sql`update seo_editorial_calendar set target_date = ${local.date}::date, target_time = ${local.time}::time, updated_at = now() where id = ${c.id}`);
      await db.execute(sql`
        insert into seo_calendar_events (calendar_id, state, from_state, note, actor, detail)
        values (${c.id}, 'scheduled', 'scheduled', ${`Moved to make room for time-sensitive news: "${item.title}".`}, ${AUTOMATION}, ${JSON.stringify({ from: at.toISOString(), to: next.toISOString(), forItem: item.id })}::jsonb)`);
    } else {
      await db.execute(sql`update seo_editorial_calendar set target_date = null, target_time = null, schedule_origin = null, updated_at = now() where id = ${c.id}`);
      await moveTo(c.id, "content_validated", { actor: AUTOMATION, db, note: `Unscheduled to make room for time-sensitive news ("${item.title}"); no other free slot within the limits.` });
    }
    return { id: c.id, to: next };
  }
  return null;
}

/**
 * What a validated item waits for (shown on the calendar), or null when the policy schedules it now. Under "auto" an
 * item is scheduled when it has a planned date or is time-sensitive news; an undated evergreen item waits for a date.
 */
export function waitingNote(settings: EditorialSettings, item: { schedule_origin: string | null; target_date: string | null; brief: Record<string, unknown> | null }): string | null {
  if (item.schedule_origin === "person") return "Ready. A person controls this item's schedule: press Schedule to publish it.";
  if (settings.policy === null) return "Ready. No publishing policy is chosen yet (Editorial → Settings), so nothing is scheduled automatically.";
  if (settings.policy === "drafts") return "Ready. The publishing policy is drafts only: review it and press Schedule to publish.";
  if (settings.policy === "approval") return "Waiting for approval: review the draft and press Schedule.";
  if (settings.paused) return `Automatic publishing is paused${settings.pauseReason ? `: ${settings.pauseReason}` : ""}.`;
  if (!item.target_date && !isTimeSensitive(item.brief)) return "Ready. It has no planned date: give it one, or press Schedule.";
  return null;
}

/** One validated item under the policy. */
async function actOnPolicy(db: Db, item: ReadyRow, settings: EditorialSettings, now: Date, actor: () => Promise<Actor>): Promise<"scheduled" | "waiting"> {
  const wait = waitingNote(settings, item);
  if (settings.policy === "approval" && item.schedule_origin !== "person" && !item.target_date) {
    // Propose a slot (shown as the planned date and time); the person's Schedule makes it real.
    const when = await proposeSlot(settings, earliestFor(item, settings, now), item.post_id, db);
    if (when) {
      const local = zonedParts(when, editorialTimeZone());
      await db.execute(sql`update seo_editorial_calendar set target_date = ${local.date}::date, target_time = ${local.time}::time, updated_at = now() where id = ${item.id} and target_date is null`);
    }
  }
  if (wait !== null) {
    await noteOn(db, item.id, wait);
    return "waiting";
  }
  // Fully automated still schedules only what could be published (D-181): a validated topic and, while the setting
  // is on, a person's approval of the post as it is. Until then it waits here, with what it waits for.
  const elig = await publicationEligibility(item.id, { mode: "schedule", db, settings, now });
  if (!elig.eligible) {
    await noteOn(db, item.id, `Ready, not scheduled yet: ${reasonsLine(elig.reasons, 900)}`);
    return "waiting";
  }
  await scheduleAutomatically(db, item, settings, now, await actor());
  return "scheduled";
}

/**
 * D-223: a validated article pushed from Git is scheduled in the earliest free slot (the owner's times and limits),
 * whatever the publishing policy, and publishes at that time. Only the emergency pause, a person's own schedule
 * (`schedule_origin` person) or publication eligibility (D-181) holds it.
 */
async function actOnGit(db: Db, item: ReadyRow, settings: EditorialSettings, now: Date, actor: () => Promise<Actor>): Promise<"scheduled" | "waiting"> {
  if (item.schedule_origin === "person") {
    await noteOn(db, item.id, "Ready. A person controls this item's schedule: press Schedule to publish it.");
    return "waiting";
  }
  if (settings.paused) {
    await noteOn(db, item.id, `Automatic publishing is paused${settings.pauseReason ? `: ${settings.pauseReason}` : ""}.`);
    return "waiting";
  }
  const elig = await publicationEligibility(item.id, { mode: "schedule", db, settings, now });
  if (!elig.eligible) {
    await noteOn(db, item.id, `Ready, not scheduled yet: ${reasonsLine(elig.reasons, 900)}`);
    return "waiting";
  }
  await scheduleAutomatically(db, item, settings, now, await actor());
  return "scheduled";
}

const DUE_DRAFTS_ROUND_KEY = "editorial_due_drafts_round";
/** Seconds between two rounds of preparation-time drafts across replicas (the worker loop runs every 30 s). */
const DUE_DRAFTS_ROUND_SECONDS = 25;

/** Draft-writing for items whose preparation time has come (only when a preparation lead is set). */
async function startDueDrafts(db: Db, settings: EditorialSettings, now: Date): Promise<number> {
  // D-184: paused with "also stop writing and images": nothing starts; deferred items wait for Resume.
  if (workHalted(settings)) return 0;
  const lead = settings.preparation.leadHours;
  // Without the SEO agent nothing writes the draft: the outline post would be made again on every tick.
  const { orchestrator } = await import("../seo-agent/endpoint");
  if ((await orchestrator()) === "legacy") return 0;
  // Phase 02 (G-RUN-6): one replica per round, so two worker pods never start writing the same item at once.
  const { claimRound } = await import("../tick-claim");
  if ((await claimRound(db, DUE_DRAFTS_ROUND_KEY, DUE_DRAFTS_ROUND_SECONDS)) === null) return 0;
  const rows = rowsOf<{ id: string; target_date: string | null; target_time: string | null; owner_id: string | null; deferred: boolean }>(
    await db.execute(sql`
      select c.id, c.target_date::text as target_date, c.target_time::text as target_time, c.owner_id, coalesce((c.brief ->> 'writingDeferred')::boolean, false) as deferred
      from seo_editorial_calendar c
      left join post p on p.id = c.post_id and p.deleted_at is null
      where c.status not in ('dropped', 'published') and c.pipeline_state in ('calendar_created', 'topic_selected')
        -- D-184: an item whose writing was held back while work was halted is written now, whatever the lead, and with
        -- or without a date (D-281: an undated one waited for ever and D-208 then sent it back to Topics without its brief).
        and ((${lead !== null} and c.target_date is not null) or c.brief ->> 'writingDeferred' = 'true')
        and (p.id is null or ltrim(p.body) like ${`${OUTLINE_MARKER}%`})
        and not exists (select 1 from seo_drafts d where d.calendar_id = c.id and d.status = 'generating')
      order by c.target_date, c.target_time nulls last limit ${TICK_BATCH}`),
  );
  let started = 0;
  for (const r of rows) {
    const due = r.deferred || (lead !== null && r.target_date !== null && publishAtOf(r.target_date.slice(0, 10), r.target_time ? r.target_time.slice(0, 5) : null).getTime() - lead * 3_600_000 <= now.getTime());
    if (!due) continue;
    try {
      if (r.deferred) await db.execute(sql`update seo_editorial_calendar set brief = brief - 'writingDeferred', pipeline_note = null where id = ${r.id}`);
      const { draftNewArticle } = await import("../seo-agent/orchestrate");
      await draftNewArticle(r.id, await automationActor(db, [r.owner_id]));
      started++;
    } catch (err) {
      log.warn("preparation-time draft did not start", { operation: "editorial_prepare", err });
    }
  }
  return started;
}

/** Whether a dated item should be written now (else the tick starts it at its preparation time). */
export function shouldDraftNow(item: { targetDate: string | null; targetTime: string | null; brief: Record<string, unknown> | null }, settings: EditorialSettings, now = new Date()): boolean {
  const lead = settings.preparation.leadHours;
  if (lead === null || !item.targetDate || isTimeSensitive(item.brief)) return true;
  return publishAtOf(item.targetDate, item.targetTime).getTime() - lead * 3_600_000 <= now.getTime();
}

/** Move drafted items on: images → validation → policy. `seen`: item:state pairs already handled in this tick. */
async function advanceReady(db: Db, settings: EditorialSettings, now: Date, seen: Set<string>, qualityOn: boolean): Promise<{ advanced: number; scheduled: number }> {
  const rows = rowsOf<ReadyRow>(
    await db.execute(sql`
      ${readySelect()}
      where c.status not in ('dropped', 'published') and p.status in ('draft', 'review')
        and (c.pipeline_state in ('article_drafted', 'images_generated', 'content_validated', 'ready_for_review')
          or (c.pipeline_state = 'validation_failed' and p.saved_at > c.pipeline_at)
          or (c.pipeline_state = 'image_generation_failed' and p.featured_image is not null))
      order by c.pipeline_at limit ${TICK_BATCH}`),
  );
  let advanced = 0;
  let scheduled = 0;
  // D-184: paused with "also stop writing and images": the image step starts no job (checkImages start: false).
  const halted = workHalted(settings);
  for (const item of rows) {
    if (item.generating || item.outline) continue;
    const key = `${item.id}:${item.pipeline_state}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let actorCache: Actor | null = null;
    const actor = async () => (actorCache ??= await automationActor(db, [item.owner_id, item.post_author]));
    // D-199: an article pushed from Git is always checked (fact check, rules, image audit), even while the quality gate
    // is off for the calendar's own drafts. Since D-223 it needs no person's approval and is scheduled automatically.
    const quality = qualityOn || isGitItem(item.brief);
    try {
      if (item.pipeline_state === "article_drafted" || item.pipeline_state === "image_generation_failed") {
        await checkImages(db, item, actor, { start: !halted });
      } else if (item.pipeline_state === "images_generated" || item.pipeline_state === "validation_failed") {
        if (quality) await qualityStep(db, item);
        else await validate(db, item);
      } else if (item.pipeline_state === "ready_for_review") {
        await awaitReview(db, item, quality);
      } else if (item.pipeline_state === "content_validated") {
        // With the quality gate on, nothing reaches the policy without a person's approval: an item validated before the
        // gate was switched on is checked first, and an approved article edited afterwards is checked (and approved) again.
        // D-223: a Git article pushed with publish rights needs no approval; only a change since its checks sends it
        // back. Pushed with a draft-only key, it is approved by a person and follows the policy like any draft (D-354).
        const git = gitSelfApproved(item.brief);
        if (quality && ((!git && !item.quality_approved) || item.changed)) {
          const note = item.quality_approved ? "Changed after approval: checking it again." : "The quality gate is on: checking it before a person approves it.";
          await moveTo(item.id, "images_generated", { actor: AUTOMATION, db, from: ["content_validated"], note });
        } else if ((await (git ? actOnGit(db, item, settings, now, actor) : actOnPolicy(db, item, settings, now, actor))) === "scheduled") scheduled++;
      }
      advanced++;
    } catch (err) {
      log.warn("editorial pipeline step failed", { operation: "editorial_advance", err });
    }
  }
  return { advanced, scheduled };
}

/** The worker tick (lib/scheduler.ts): a topic for every calendar item (D-217), undated leftovers back to Topics (D-208), preparation-time drafts, then drafted items through images, checks and policy. */
export async function editorialTick(now = new Date()): Promise<{ drafted: number; advanced: number; scheduled: number; returned: number }> {
  const db = await getDb();
  const settings = await getEditorialSettings();
  // D-217: calendar items that reached the calendar without a topic get a linked one, so Topics lists every item.
  const { linkCalendarTopics } = await import("./calendar-topics");
  await linkCalendarTopics(db, now).catch((err) => log.warn("calendar items not linked to topics", { operation: "editorial_link_topics", err }));
  // D-208: undated items that were never started go back to Topics, where validation and ranking plan them.
  const { returnUndatedItems } = await import("./calendar-leftovers");
  const returned = await returnUndatedItems(db, settings, now).catch((err) => {
    log.warn("undated calendar items not checked", { operation: "editorial_return_undated", err });
    return 0;
  });
  const drafted = await startDueDrafts(db, settings, now);
  // Quality check runs whose agent run ended without reporting get those checks as unverified (D-180).
  const quality = await import("./quality/service");
  await quality.pollRunning().catch((err) => log.warn("quality runs not polled", { operation: "quality_poll", err }));
  const qualityOn = (await (await import("./quality/settings")).getQualitySettings(db)).enabled;
  // Up to three passes, so a drafted item can go images → checks → policy in one tick; each item:state once.
  const seen = new Set<string>();
  let advanced = 0;
  let scheduled = 0;
  for (let pass = 0; pass < 3; pass++) {
    const r = await advanceReady(db, settings, now, seen, qualityOn);
    advanced += r.advanced;
    scheduled += r.scheduled;
    if (!r.advanced) break;
  }
  // D-181: lifecycle changes no pipeline move records (an edit that makes an approval stale, a topic validated later),
  // then the publication attempts: recovering lost ones and the web app's live checks.
  await syncOpenLifecycles({ db, requireApproval: settings.requireApproval }).catch((err) => log.warn("editorial lifecycle sweep failed", { operation: "editorial_lifecycle", err }));
  const { publicationSweep, publishRequestsTick } = await import("./publication");
  // D-192: a person's Publish / Schedule that waited for images, checks or its time is carried out once they clear.
  await publishRequestsTick(now, { db }).catch((err) => log.warn("publish requests not checked", { operation: "editorial_publish", err }));
  await publicationSweep(now).catch((err) => log.warn("publication sweep failed", { operation: "editorial_publish", err }));
  // D-192: the opt-in email about items stuck past the owner's threshold (off unless both are set).
  const { failedAlertTick, stuckAlertTick } = await import("./stuck-alerts");
  await stuckAlertTick(now, { db }).catch((err) => log.warn("stuck item alert failed", { operation: "editorial_stuck", err }));
  // Phase 02 (G-OBS-3): an email as soon as an item enters a failed step (on unless the owner turns it off).
  await failedAlertTick(now, { db }).catch((err) => log.warn("failed item notice failed", { operation: "editorial_failed", err }));
  return { drafted, advanced, scheduled, returned };
}
