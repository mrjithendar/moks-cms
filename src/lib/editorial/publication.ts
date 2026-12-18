import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import { recordEditorialPublication, recordPublicationRefused, type REFUSAL_PATHS } from "../metrics";
import { afterPostChange, PostError, publishPost, publishScheduledPost, updatePost, type Actor, type PostRow, type QueuedPublish } from "../posts";
import { canApprove, gates, onlySelfClearing, publicationEligibility, queuedMessage, readinessChecklist, reasonsLine, type Checklist, type Eligibility, type EligibilityMode, type PendingContent, type Reason } from "./eligibility";
import { APPROVAL_CURRENT_SQL, FIELD_LABELS, LIFECYCLE_LABELS, lifecycleNote, lifecycleOf, lifecycleSnapshot, listLifecycleEvents, LifecycleError, syncLifecycle, type LifecycleEvent, type LifecycleView } from "./lifecycle";
import { AUTOMATION, automationActor, MIN_LEAD_MS, moveTo } from "./pipeline";
import { calendarPublished, calendarPublishFailed, dueCalendarItems, type DueCalendarItem } from "./publishing";
import { appendPublicationAudit, AUDIT_EVENT_LABELS, GIT_SELF_APPROVED_SQL, GOVERNANCE_LABELS, governanceStatus, nextAuditTime, notePublicationAudit, publicationAuditOf, type AuditRecord, type GovernanceStatus } from "./governance";
import { getEditorialSettings } from "./settings";

/**
 * Publication of calendar posts (D-181): publish_flow and the editorial lifecycle's person actions.
 *
 * A calendar post goes live only through one of these, and each checks publicationEligibility() (eligibility.ts):
 *
 * - the publish tick (posts.ts publishDuePosts → publishDue below): for a scheduled post whose time has come, it
 *   checks eligibility, records an attempt (seo_publications, "pending") and starts publish_flow for it in the SEO
 *   agent; without the agent (or when the agent did not pick the attempt up in time) the web app runs the same steps
 *   itself. publish_flow (seo-agent app/flows/publish.py, calendar mode) calls back: claim (eligibility again, then
 *   pending → claimed with a lease), publish (eligibility again, then the post, its revision, its audit entry and the
 *   attempt in one transaction), verify (the live page: HTTP status, canonical URL, title and meta description,
 *   structured data). At most one attempt per item is in progress and at most one published attempt per post
 *   (unique indexes), so two replicas, a retried request or a second run can never publish a post twice; a retried
 *   publish replays its result;
 * - a person's save that publishes or schedules the post (the editor, the calendar's Schedule, the review queue's
 *   Approve & publish, the API): posts.ts updatePost calls calendarPublishGate() below, which refuses the save when
 *   the post is not eligible and records the person's approval of what they saved.
 *
 * AI has no way around it: the automation, flows and API keys are never approvers (eligibility.ts canApprove), and the
 * approval is bound to the post's content (an edit after it asks for a new one).
 *
 * Person actions: approve, reject (a reason), mark the topic validated (a reason), retry a failed publication, cancel
 * a publication that has not started, verify the live page again.
 */
export class PublicationError extends Error {
  constructor(
    message: string,
    readonly status = 409,
    readonly code = "publication",
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

/** An attempt the agent did not claim within this long is lost; the next one runs in the web app. */
export const PENDING_LEASE_MS = 10 * 60_000;
/** A claimed attempt must publish within this long, or the tick recovers it. */
export const CLAIM_LEASE_MS = 5 * 60_000;
/** The web app's own live checks after it published (the agent's publish_flow uses its verify_delays). */
export const VERIFY_DELAYS_MS = [40_000, 30_000, 60_000] as const;
/** A publish_flow run that published but never reported its live check: the web app checks after this long. */
const FLOW_VERIFY_GRACE_MS = 10 * 60_000;
const VERIFY_ACTOR = "publication-verify";

export type PublicationStatus = "pending" | "claimed" | "published" | "failed" | "cancelled";
export type PublicationTrigger = "schedule" | "retry" | "review" | "editor";
export type Verification = { state: "pending" | "passed" | "retrying" | "failed"; attempts: number; checks?: { key: string; ok: boolean; detail: string }[]; checkedAt?: string; nextAt?: string | null; url?: string };

export type Publication = {
  id: string;
  calendarId: string;
  postId: string;
  attempt: number;
  trigger: PublicationTrigger;
  requestedBy: string | null;
  executor: "flow" | "web";
  status: PublicationStatus;
  runId: string | null;
  claimedAt: string | null;
  leaseUntil: string | null;
  publishedAt: string | null;
  publicUrl: string | null;
  postVersion: number | null;
  eligibility: Record<string, unknown> | null;
  verification: Verification | null;
  error: string | null;
  errorType: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** D-340: when the work that follows a publication (calendar item, caches, search engines, moks-rag) finished. */
  afterPublishAt: string | null;
  afterPublishError: string | null;
};

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
const json = <T>(v: unknown): T | null => (v === null || v === undefined ? null : ((typeof v === "string" ? JSON.parse(v) : v) as T));

function toPublication(r: Row): Publication {
  return {
    id: String(r.id),
    calendarId: String(r.calendar_id),
    postId: String(r.post_id),
    attempt: Number(r.attempt),
    trigger: r.trigger as PublicationTrigger,
    requestedBy: (r.requested_by as string | null) ?? null,
    executor: r.executor as "flow" | "web",
    status: r.status as PublicationStatus,
    runId: (r.run_id as string | null) ?? null,
    claimedAt: iso(r.claimed_at),
    leaseUntil: iso(r.lease_until),
    publishedAt: iso(r.published_at),
    publicUrl: (r.public_url as string | null) ?? null,
    postVersion: r.post_version === null || r.post_version === undefined ? null : Number(r.post_version),
    eligibility: json<Record<string, unknown>>(r.eligibility),
    verification: json<Verification>(r.verification),
    error: (r.error as string | null) ?? null,
    errorType: (r.error_type as string | null) ?? null,
    createdAt: iso(r.created_at)!,
    finishedAt: iso(r.finished_at),
    afterPublishAt: iso(r.after_publish_at),
    afterPublishError: (r.after_publish_error as string | null) ?? null,
  };
}

export async function getPublication(id: string, db?: Db): Promise<Publication | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  db ??= await getDb();
  const [r] = rowsOf<Row>(await db.execute(sql`select * from seo_publications where id = ${id}`));
  return r ? toPublication(r) : null;
}

/** An item's publication attempts, newest first. */
export async function publicationsFor(calendarId: string, limit = 20, db?: Db): Promise<Publication[]> {
  db ??= await getDb();
  return rowsOf<Row>(await db.execute(sql`select * from seo_publications where calendar_id = ${calendarId} order by created_at desc limit ${limit}`)).map(toPublication);
}

const eligibilityDetail = (e: Eligibility) => ({ eligible: e.eligible, verdict: e.verdict, reasons: e.reasons, checkedAt: e.checkedAt });

async function publicUrlOf(row: { collection: string; slug: string }): Promise<string> {
  const { siteOrigin } = await import("../seo-intel/urls");
  return `${siteOrigin().origin}/${row.collection}/${row.slug}`;
}

async function sync(calendarId: string, actor: string, reason: string | null, detail: Record<string, unknown> = {}, db?: Db): Promise<void> {
  await syncLifecycle([calendarId], { actor, reason, detail, db }).catch((err) => log.warn("editorial lifecycle not updated", { operation: "editorial_lifecycle", err }));
}

const uniqueViolation = (e: unknown) => {
  const x = e as { code?: string; cause?: { code?: string } };
  return x?.code === "23505" || x?.cause?.code === "23505";
};

// --- Approvals ------------------------------------------------------------------------------------------------------

export type ApprovalSource = "approve" | "schedule" | "review" | "editor" | "quality";

/**
 * Record a person's approval of the post as it is stored now (its content hash). Clears a rejection and a cancellation.
 * D-354: the approval and its append-only governance record (seo_publication_audit) are one statement, so neither
 * exists without the other, whether or not the caller is inside a transaction.
 */
async function recordApproval(db: Db, calendarId: string, actor: Actor, source: ApprovalSource, note: string | null, opts: { blockersChecked?: boolean } = {}): Promise<void> {
  // KAN-184 (D-383): the record says whether the critical blockers were checked on this version before it was approved.
  const detail = JSON.stringify({ source, ...(note ? { note: note.slice(0, 1000) } : {}), ...(opts.blockersChecked === undefined ? {} : { blockersChecked: opts.blockersChecked }) });
  await db.execute(sql`
    with approved as (
      update seo_editorial_calendar set approved_by = ${actor.id}, approved_by_label = ${actor.label.slice(0, 200)}, approved_at = now(), approval_source = ${source},
        approval_note = ${note ? note.slice(0, 1000) : null}, approved_content_hash = editorial_content_hash(post_id),
        rejected_by = null, rejected_at = null, rejected_reason = null,
        publication_cancelled_by = null, publication_cancelled_at = null, publication_cancelled_reason = null, updated_at = now()
      where id = ${calendarId} and post_id is not null returning id, post_id, approved_content_hash
    )
    insert into seo_publication_audit (calendar_id, post_id, event, actor, actor_id, post_version, content_hash, detail, created_at)
    select a.id, a.post_id, 'approved', ${actor.label.slice(0, 200)}, ${actor.id}, p.version, a.approved_content_hash, ${detail}::jsonb,
      ${nextAuditTime(sql`prior.calendar_id = a.id or prior.post_id = a.post_id`)}
    from approved a left join post p on p.id = a.post_id`);
}

function requireApprover(actor: Actor | null | undefined, what: string): asserts actor is Actor {
  if (!canApprove(actor)) throw new PublicationError(`Only an admin signed in as themselves can ${what}. The automation, flows and API keys cannot.`, 403, "forbidden");
}

async function itemOrThrow(calendarId: string, db: Db) {
  const snap = await lifecycleSnapshot(calendarId, { db });
  if (!snap) throw new PublicationError("Calendar item not found.", 404, "not_found");
  const [row] = rowsOf<{ post_id: string | null; post_status: string | null; pipeline_state: string; schedule_origin: string | null; next_publish_at: string | null }>(
    await db.execute(sql`select c.post_id, p.status as post_status, c.pipeline_state, c.schedule_origin, c.next_publish_at from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${calendarId}`),
  );
  return { ...snap, row: row! };
}

type RefusalPath = (typeof REFUSAL_PATHS)[number];

/** KAN-184 (D-383): count what refused a publication, once per reason; a wait (not due yet, images running) is no refusal. */
function countRefused(path: RefusalPath, reasons: Pick<Reason, "code" | "kind">[]): void {
  for (const code of new Set(reasons.filter((r) => r.kind !== "wait").map((r) => r.code))) recordPublicationRefused(path, code);
}

/**
 * Phase 11 (D-355): no approval while a critical quality check fails on the post as it is now (claims without
 * evidence, invented citations, failed Lab runs, wrong versions, fact-check errors, no research). No score and no
 * switch overrides this. KAN-184 (D-383): read through eligibility's gates.critical, the same reader every publish path
 * asks (publicationEligibility requirement 3), so an approval and a publication can never disagree on a blocker.
 */
async function refuseCriticalBlockers(db: Db, calendarId: string, postId: string, path: RefusalPath): Promise<void> {
  const blockers = await gates.critical({ calendarId, postId }, db);
  if (!blockers.length) return;
  recordPublicationRefused(path, "critical_blocker");
  throw new PublicationError("Not approved: critical quality checks failed on the post as it is now. Fix them (or accept the claims a person has checked) and approve again.", 409, "quality", blockers.map((f) => `${f.label}: ${f.explanation}`));
}

/**
 * A person approves the post as it is now for publication. The one approval function (KAN-184, D-383): Calendar's
 * Approve and the quality review's Approve (approvalFromQualityReview) both come here, so both refuse the same things.
 * The draft must be ready for review (written, images, checks passed); a published or publishing item cannot be
 * approved. Under the policy "Fully automated" the next tick schedules it; under the others, Schedule publishes it. An
 * item waiting in the quality review (D-180, pipeline state ready_for_review) is approved there too (approveQuality:
 * every mandatory check passed on this version, else refused with the failures). The approval, its append-only record
 * and its security-log entry commit together or not at all.
 */
export async function approvePublication(calendarId: string, actor: Actor, opts: { note?: string | null; db?: Db; source?: Extract<ApprovalSource, "approve" | "quality"> } = {}): Promise<LifecycleView> {
  const source = opts.source ?? "approve";
  const path: RefusalPath = source === "quality" ? "quality" : "approve";
  if (!canApprove(actor)) recordPublicationRefused(path, "forbidden");
  requireApprover(actor, "approve a publication");
  const db = opts.db ?? (await getDb());
  const { derived, row } = await itemOrThrow(calendarId, db);
  const refuse = (e: Error): never => {
    recordPublicationRefused(path, "state");
    throw e;
  };
  if (!row.post_id) refuse(new PublicationError("There is no draft post to approve yet.", 409));
  if (derived.publication === "published") refuse(new LifecycleError("This article is already published."));
  if (derived.publication === "publishing") refuse(new LifecycleError("Publishing has started: there is nothing left to approve."));
  if (derived.draft !== "ready_for_review" && derived.draft !== "approved") {
    refuse(new LifecycleError(`The draft is ${derived.draft.replace(/_/g, " ")}: it can be approved once it is written, has its images and passed the checks.`));
  }
  const postId = row.post_id!;
  if (row.pipeline_state === "ready_for_review") {
    const { approveQuality } = await import("./quality/approve");
    const { QualityError } = await import("./quality/service");
    try {
      await approveQuality(calendarId, actor, { note: opts.note ?? null });
    } catch (e) {
      if (e instanceof QualityError) {
        recordPublicationRefused(path, "quality_check");
        throw new PublicationError(`Not approved: ${e.message}`, e.status, "quality", e.issues);
      }
      throw e;
    }
  }
  await refuseCriticalBlockers(db, calendarId, postId, path);
  // KAN-184: no approval without its security-log entry (the approval and its publication record are one statement).
  await db.transaction(async (tx) => {
    await recordApproval(tx, calendarId, actor, source, opts.note ?? null, { blockersChecked: true });
    await audit(actor, "seo.calendar.approve", calendarId, { postId, source, note: opts.note ?? null }, { db: tx });
  });
  const reason = source === "quality" ? (opts.note ? `Approved in the quality review: ${opts.note}` : "Approved in the quality review.") : opts.note ? `Approved: ${opts.note}` : "Approved for publication.";
  const changes = await syncLifecycle([calendarId], { actor: actor.label, reason, detail: { source }, db });
  if (!changes.some((c) => c.field === "draft")) await lifecycleNote(calendarId, "draft", { actor: actor.label, reason: opts.note ? `Approved again: ${opts.note}` : "Approved again.", db });
  return (await lifecycleOf(calendarId, db))!;
}

/**
 * The quality review's Approve (D-180, POST /api/admin/editorial/quality/{id}) by an admin signed in as themselves is
 * also their approval for publication of the post as it is now, so nobody approves twice. KAN-184 (D-383): it is
 * approvePublication, with the same state checks and critical blockers. Anyone else's (an API key) approves the
 * checks only. Returns whether it counted.
 */
export async function approvalFromQualityReview(calendarId: string, actor: Actor, note: string | null = null): Promise<boolean> {
  if (!canApprove(actor)) return false;
  await approvePublication(calendarId, actor, { note, source: "quality" });
  return true;
}

/**
 * A person sends the draft back with a reason: a scheduled post goes back to draft, the approval is withdrawn, the
 * pipeline shows validation failed with the reason, and a person controls the item's schedule from now on. Editing
 * the post reopens it (the pipeline checks it again).
 */
export async function rejectDraft(calendarId: string, actor: Actor, reason: string, opts: { db?: Db } = {}): Promise<LifecycleView> {
  requireApprover(actor, "reject a draft");
  const why = reason.trim();
  if (!why) throw new PublicationError("Say why the draft is rejected.", 400, "reason_required");
  const db = opts.db ?? (await getDb());
  const { derived, row } = await itemOrThrow(calendarId, db);
  if (!row.post_id) throw new PublicationError("There is no draft to reject yet.", 409);
  if (derived.publication === "published" || derived.publication === "publishing") throw new LifecycleError(`The publication is ${derived.publication}: it cannot be rejected now.`);
  if (derived.draft === "cancelled") throw new LifecycleError("This item is cancelled.");
  if (row.post_status === "scheduled") await updatePost(actor, row.post_id, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
  await db.execute(sql`
    update seo_editorial_calendar set rejected_by = ${actor.label.slice(0, 200)}, rejected_at = now(), rejected_reason = ${why.slice(0, 1000)},
      approved_by = null, approved_by_label = null, approved_at = null, approval_source = null, approval_note = null, approved_content_hash = null,
      schedule_origin = 'person', publish_attempts = 0, next_publish_at = null, updated_at = now()
    where id = ${calendarId}`);
  await clearPublishRequest(db, calendarId);
  await moveTo(calendarId, "validation_failed", { actor: actor.label, db, note: `Rejected by ${actor.label}: ${why}`.slice(0, 1000), detail: { rejected: true } });
  await audit(actor, "seo.calendar.reject", calendarId, { postId: row.post_id, reason: why.slice(0, 1000) }, { db });
  await notePublicationAudit(db, { calendarId, event: "approval_cleared", actor, detail: { reason: why.slice(0, 1000), rejected: true } });
  await sync(calendarId, actor.label, `Rejected: ${why}`, {}, db);
  return (await lifecycleOf(calendarId, db))!;
}

/** A person marks the topic validated with a reason (validation not run, held, or found invalid). */
export async function markTopicValidated(calendarId: string, actor: Actor, reason: string, opts: { db?: Db } = {}): Promise<LifecycleView> {
  requireApprover(actor, "mark a topic validated");
  const why = reason.trim();
  if (!why) throw new PublicationError("Say why the topic counts as validated.", 400, "reason_required");
  const db = opts.db ?? (await getDb());
  const { derived } = await itemOrThrow(calendarId, db);
  if (derived.validation === "valid") throw new LifecycleError("The topic is already validated.");
  if (derived.topic === "completed" || derived.topic === "cancelled") throw new LifecycleError(`The topic is ${derived.topic}.`);
  await db.execute(sql`
    update seo_editorial_calendar set validation_override_by = ${actor.label.slice(0, 200)}, validation_override_at = now(), validation_override_reason = ${why.slice(0, 1000)}, updated_at = now()
    where id = ${calendarId}`);
  await audit(actor, "seo.calendar.validation_override", calendarId, { from: derived.validation, reason: why.slice(0, 1000) }, { db });
  await sync(calendarId, actor.label, `Marked validated: ${why}`, { override: true }, db);
  return (await lifecycleOf(calendarId, db))!;
}

/**
 * A person cancels a publication that has not started: a scheduled post goes back to draft, an attempt the agent has
 * not claimed yet is cancelled (its claim then fails). Refused once publishing has started (it finishes or fails
 * within minutes) and once published (unpublish in the editor). The calendar date stays: that is the topic's.
 */
export async function cancelPublication(calendarId: string, actor: Actor, reason: string | null, opts: { db?: Db } = {}): Promise<LifecycleView> {
  requireApprover(actor, "cancel a publication");
  const db = opts.db ?? (await getDb());
  const { derived, row } = await itemOrThrow(calendarId, db);
  if (derived.publication === "published") throw new LifecycleError("This article is already published: unpublish it in the post editor instead.");
  if (derived.publication === "cancelled") throw new LifecycleError("This publication is already cancelled.");
  const claimed = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_publications where calendar_id = ${calendarId} and status = 'claimed'`));
  if (claimed.length) throw new LifecycleError("Publishing has started and cannot be cancelled safely; it finishes or fails within minutes.");
  const why = reason?.trim() || null;
  const pending = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_publications set status = 'cancelled', error_type = 'cancelled', error = ${`Cancelled by ${actor.label}${why ? `: ${why}` : ""}`.slice(0, 1000)}, finished_at = now(), lease_until = null, updated_at = now()
      where calendar_id = ${calendarId} and status = 'pending' returning id`),
  );
  if (row.post_id && row.post_status === "scheduled") await updatePost(actor, row.post_id, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
  await db.execute(sql`
    update seo_editorial_calendar set publication_cancelled_by = ${actor.label.slice(0, 200)}, publication_cancelled_at = now(), publication_cancelled_reason = ${why ? why.slice(0, 1000) : null},
      schedule_origin = 'person', publish_attempts = 0, next_publish_at = null, updated_at = now()
    where id = ${calendarId}`);
  await clearPublishRequest(db, calendarId);
  await moveTo(calendarId, "content_validated", { actor: actor.label, db, note: `Publication cancelled by ${actor.label}${why ? `: ${why}` : ""}. Approve or schedule it again to publish it.`.slice(0, 1000), from: ["scheduled", "publish_failed"] });
  await audit(actor, "seo.calendar.publication_cancel", calendarId, { postId: row.post_id, reason: why, cancelledAttempts: pending.map((p) => p.id) }, { db });
  await notePublicationAudit(db, { calendarId, event: "publication_cancelled", actor, detail: { reason: why, cancelledAttempts: pending.map((p) => p.id) } });
  recordEditorialPublication("cancelled");
  await sync(calendarId, actor.label, `Publication cancelled${why ? `: ${why}` : ""}`, {}, db);
  return (await lifecycleOf(calendarId, db))!;
}

/**
 * D-295 (KAN-128): a calendar article unpublished in the post editor (published → draft or review) goes back to
 * Validated, as Cancel publication does: pipeline `content_validated` with the note "Unpublished by X in the post
 * editor. Approve or schedule it again to publish it", the stored status back to in review, `published_at` cleared and
 * the publication cancelled (a new approval or Schedule clears it), and its published attempts marked `unpublished`, so
 * publishing it again is not refused as a duplicate. Results and the outcome metrics count only items
 * whose post is published, so it leaves them until it is published again. Returns the calendar ids moved.
 */
export async function afterPostUnpublished(postId: string, actor: Actor, opts: { db?: Db } = {}): Promise<string[]> {
  const db = opts.db ?? (await getDb());
  const items = rowsOf<{ id: string }>(
    await db.execute(sql`
      select c.id from seo_editorial_calendar c join post p on p.id = c.post_id
      where c.post_id = ${postId} and c.status <> 'dropped' and (c.status = 'published' or c.pipeline_state = 'published') and p.status <> 'published'`),
  );
  const note = `Unpublished by ${actor.label} in the post editor. Approve or schedule it again to publish it.`.slice(0, 1000);
  for (const { id } of items) {
    await db.execute(sql`
      update seo_editorial_calendar set status = 'in_review', published_at = null,
        publication_cancelled_by = ${actor.label.slice(0, 200)}, publication_cancelled_at = now(), publication_cancelled_reason = 'Unpublished in the post editor',
        schedule_origin = 'person', publish_attempts = 0, next_publish_at = null, updated_at = now()
      where id = ${id}`);
    // The attempts that published it stay as history, marked so they no longer count as "already published" (the
    // eligibility check) and their live check stops.
    await db.execute(sql`
      update seo_publications set error_type = 'unpublished', error = ${note}, updated_at = now()
      where calendar_id = ${id} and status = 'published' and error_type is distinct from 'unpublished'`);
    await clearPublishRequest(db, id);
    await moveTo(id, "content_validated", { actor: actor.label, db, note, from: ["published"] });
    await audit(actor, "seo.calendar.unpublished", id, { postId }, { db });
    await notePublicationAudit(db, { calendarId: id, event: "unpublished", actor });
    await sync(id, actor.label, "Unpublished in the post editor", { unpublished: true }, db);
  }
  return items.map((r) => String(r.id));
}

/**
 * A person retries a failed publication: the post is scheduled again two minutes from now (their retry is their
 * approval of the post as it is, as Schedule is) and the attempts start over. While a failed attempt waits for its
 * next try, retry runs it at the next tick instead.
 */
export async function retryPublication(calendarId: string, actor: Actor, opts: { db?: Db; now?: Date } = {}): Promise<LifecycleView> {
  requireApprover(actor, "retry a publication");
  const db = opts.db ?? (await getDb());
  const now = opts.now ?? new Date();
  const { derived, row } = await itemOrThrow(calendarId, db);
  if (!row.post_id) throw new PublicationError("There is no post to publish.", 409);
  if (row.post_status === "scheduled" && row.next_publish_at) {
    await db.execute(sql`update seo_editorial_calendar set next_publish_at = null, updated_at = now() where id = ${calendarId}`);
    await audit(actor, "seo.calendar.publication_retry", calendarId, { postId: row.post_id, now: true }, { db });
    await lifecycleNote(calendarId, "publication", { actor: actor.label, reason: "Retry now: the waiting time after the failed attempt is skipped.", db });
    return (await lifecycleOf(calendarId, db))!;
  }
  if (derived.publication !== "failed") throw new LifecycleError(`The publication is ${derived.publication.replace(/_/g, " ")}: only a failed publication can be retried.`);
  const at = new Date(now.getTime() + MIN_LEAD_MS + 5_000).toISOString();
  try {
    await publishPost(actor, row.post_id, { publishedAt: at }, { approvalSource: "schedule" }, now);
  } catch (e) {
    if (e instanceof PostError) throw new PublicationError(`Not scheduled: ${e.message}`, e.status === 409 ? 409 : 400, "ineligible", e.issues);
    throw e;
  }
  await db.execute(sql`
    update seo_editorial_calendar set schedule_origin = 'person', scheduled_by = ${actor.id}, publish_attempts = 0, next_publish_at = null, last_publish_error = null, updated_at = now()
    where id = ${calendarId}`);
  await moveTo(calendarId, "scheduled", { actor: actor.label, db, note: null, detail: { publishAt: at, retry: true } });
  await audit(actor, "seo.calendar.publication_retry", calendarId, { postId: row.post_id, publishAt: at }, { db });
  recordEditorialPublication("retrying");
  await sync(calendarId, actor.label, "Publication retried.", { publishAt: at }, db);
  return (await lifecycleOf(calendarId, db))!;
}

// --- Rollback (D-354) -------------------------------------------------------------------------------------------------

/** The fields a rollback restores: everything editorial_content_hash covers except the URL (collection, slug). */
const ROLLBACK_FIELDS = [
  "title", "description", "body", "category", "tags", "contentType", "canonicalUrl", "featuredImage", "sources", "seoTitle", "seoDescription",
  "socialTitle", "socialDescription", "socialImage", "noindex", "membersOnly", "customJsonLd", "sponsored", "sponsor",
] as const;

export type RollbackTarget = { version: number; contentHash: string; at: string; by: string; event: "published" | "rolled_back" };

/**
 * The versions of the item's post that a rollback may restore: each was published from this calendar item (or put
 * live by an earlier rollback), so a person approved exactly that content (its content hash). Newest first; the live
 * content itself and versions with no saved revision are left out.
 */
export async function rollbackTargets(calendarId: string, db?: Db): Promise<{ currentVersion: number | null; targets: RollbackTarget[] }> {
  db ??= await getDb();
  const [cur] = rowsOf<{ post_id: string | null; version: number | null; hash: string | null; status: string | null }>(
    await db.execute(sql`select c.post_id, p.version, p.status, case when p.id is null then null else editorial_content_hash(p.id) end as hash
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${calendarId}`),
  );
  if (!cur?.post_id || cur.version === null || cur.status !== "published") return { currentVersion: cur?.version ?? null, targets: [] };
  const rows = rowsOf<{ post_version: number; content_hash: string; created_at: string | Date; actor: string; event: "published" | "rolled_back" }>(
    await db.execute(sql`
      select distinct on (a.post_version) a.post_version, a.content_hash, a.created_at, a.actor, a.event
      from seo_publication_audit a
      where a.calendar_id = ${calendarId} and a.post_id = ${cur.post_id} and a.event in ('published', 'rolled_back')
        and a.post_version is not null and a.content_hash is not null and a.post_version < ${cur.version} and a.content_hash <> ${cur.hash}
        and exists (select 1 from revision r where r.entity = 'post' and r.entity_id = ${cur.post_id}::text and r.version = a.post_version)
      order by a.post_version desc, a.created_at desc`),
  );
  return {
    currentVersion: cur.version,
    targets: rows.map((r) => ({ version: Number(r.post_version), contentHash: r.content_hash, at: new Date(r.created_at).toISOString(), by: r.actor, event: r.event })),
  };
}

/**
 * Roll a published calendar post back to an earlier published version, as one governed action (D-354): an admin
 * signed in as themselves, a reason, the version they saw (no lost edit), and a version this item published before.
 * The content of that revision is restored through the post's own update path (a new version; history is never
 * rewritten); inside the same transaction its content hash must equal the hash that was approved and published, the
 * person's approval of it is recorded and a `rolled_back` governance record is written, so none exists without the
 * others. The URL is never changed (a version with another URL is refused). Then the live check runs again.
 */
export async function rollbackToVersion(
  calendarId: string,
  actor: Actor,
  input: { version: number; reason: string; expectedVersion: number },
  deps: VerifyDeps = {},
): Promise<{ version: number; restoredVersion: number; verification: Verification | null }> {
  requireApprover(actor, "roll back a published post");
  const reason = input.reason.trim().slice(0, 1000);
  if (!reason) throw new PublicationError("Say why the post is rolled back.", 400, "invalid");
  const db = await getDb();
  const [item] = rowsOf<{ post_id: string | null; status: string | null; version: number | null; collection: string | null; slug: string | null }>(
    await db.execute(sql`select c.post_id, p.status, p.version, p.collection, p.slug from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${calendarId}`),
  );
  if (!item) throw new PublicationError("Calendar item not found.", 404, "not_found");
  if (!item.post_id || item.status !== "published" || item.version === null) throw new PublicationError("Only a published post can be rolled back.", 409, "not_published");
  const postId = item.post_id;
  if (item.version !== input.expectedVersion) throw new PublicationError(`The post changed since you opened it (it is at version ${item.version} now). Reload and choose again.`, 409, "conflict");
  const { targets } = await rollbackTargets(calendarId, db);
  const target = targets.find((t) => t.version === input.version);
  if (!target) throw new PublicationError(`Version ${input.version} was not published from this item, or it is what is live now, so it cannot be rolled back to here. The editor's history can restore it; it then needs an approval.`, 409, "not_a_target");
  const { getAutosave, getRevision } = await import("../revisions");
  if (await getAutosave(actor, "post", postId)) throw new PublicationError("You have unsaved editor changes for this post. Save or discard them first.", 409, "conflict");
  const [rev] = rowsOf<{ id: string }>(await db.execute(sql`select id from revision where entity = 'post' and entity_id = ${postId} and version = ${input.version} order by created_at desc limit 1`));
  const prev = (await getRevision("post", postId, rev!.id)).payload as Record<string, unknown>;
  if (prev.collection !== item.collection || prev.slug !== item.slug) throw new PublicationError(`Version ${input.version} had another URL (/${String(prev.collection)}/${String(prev.slug)}). A rollback never moves the post; restore it in the editor.`, 409, "url_changed");
  const patch = Object.fromEntries(ROLLBACK_FIELDS.filter((f) => f in prev).map((f) => [f, prev[f]]));
  const detail = { fromVersion: item.version, restoredVersion: input.version, reason };
  const row = await updatePost(actor, postId, patch, {
    baseVersion: item.version,
    reason: "rollback",
    inTransaction: async (tx) => {
      const [h] = rowsOf<{ hash: string }>(await tx.execute(sql`select editorial_content_hash(${postId}::uuid) as hash`));
      if (h?.hash !== target.contentHash) throw new PublicationError(`Version ${input.version} could not be restored exactly as it was published; nothing was changed.`, 409, "rollback_mismatch");
      // KAN-184 (D-383): a rollback restores, exactly (checked above), a version that already passed its checks and was
      // published; its critical blockers are not read again, so a rollback stays possible while a check is failing on
      // the current text. The record says so (blockersChecked false).
      await recordApproval(tx, calendarId, actor, "approve", `Rollback to version ${input.version}: ${reason}`, { blockersChecked: false });
      await appendPublicationAudit(tx, { calendarId, event: "rolled_back", actor, detail });
    },
  });
  recordEditorialPublication("rolled_back");
  await audit(actor, "seo.calendar.publication_rolled_back", calendarId, { postId, ...detail, newVersion: row.version }, { db });
  await lifecycleNote(calendarId, "publication", { actor: actor.label, reason: `Rolled back to version ${input.version} (now version ${row.version}): ${reason}`.slice(0, 1000), detail, db });
  const [pub] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_publications where calendar_id = ${calendarId} and status = 'published' order by created_at desc limit 1`));
  const verification = pub ? await verifyPublication(pub.id, { ...deps, attempt: 1, final: true, by: actor.label }).catch((err) => (log.warn("live check after a rollback failed to run", { operation: "editorial_rollback", err }), null)) : null;
  return { version: row.version, restoredVersion: input.version, verification };
}

/** A person checks the live page of the item's published attempt again (one check, its result stored). */
export async function verifyAgain(calendarId: string, actor: Actor, deps: VerifyDeps = {}): Promise<Verification> {
  requireApprover(actor, "check a publication again");
  const db = await getDb();
  const [r] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_publications where calendar_id = ${calendarId} and status = 'published' order by created_at desc limit 1`));
  if (!r) throw new PublicationError("This item has no published attempt to check.", 409);
  return verifyPublication(r.id, { ...deps, attempt: 1, final: true, by: actor.label });
}

// --- A person's save that publishes or schedules a calendar post (posts.ts updatePost) ---------------------------

export type CalendarGate = {
  calendarId: string;
  /**
   * D-192: set when the post is not eligible yet but only waits for what clears on its own and the saver can approve:
   * the save keeps the post's status, after() records the person's request, and the publish tick carries it out.
   */
  queued?: QueuedPublish;
  /** Inside the save's transaction: a save by someone who is not an approver must not change what was approved. */
  check(tx: Db, row: PostRow): Promise<void>;
  /** After the save: the person's approval, the published attempt, the calendar item and the lifecycle. */
  after(row: PostRow): Promise<void>;
};

/**
 * Called by posts.ts updatePost when a save takes a post live (scheduled or published). Null when the post is not a
 * calendar post. Throws a PostError (409, the reasons as issues) when the post is not eligible; an admin signed in as
 * themselves counts as the approval (their save is it), anyone else needs a current approval and must not change
 * what was approved in the same save.
 */
export async function calendarPublishGate(actor: Actor, postId: string, next: { status: string; publishedAt?: string | null } & PendingContent, opts: { approvalSource?: ApprovalSource; requestTextHash?: string | null } = {}): Promise<CalendarGate | null> {
  const db = await getDb();
  const [item] = rowsOf<{ id: string; git_self_approved: boolean }>(
    await db.execute(sql`select c.id, coalesce(${sql.raw(GIT_SELF_APPROVED_SQL)}, false) as git_self_approved from seo_editorial_calendar c where c.post_id = ${postId} and c.status <> 'dropped' order by c.created_at desc limit 1`),
  );
  if (!item) return null;
  const settings = await getEditorialSettings();
  const approver = canApprove(actor) ? actor : null;
  const mode: EligibilityMode = next.status === "published" ? "publish_now" : "schedule";
  const elig = await publicationEligibility(item.id, { mode, db, settings, approver, pending: { body: next.body, hasCover: next.hasCover } });
  const source = opts.approvalSource ?? "editor";
  // D-354: a request is bound to the text as it is when the person asks, so it is not taken while the draft is still
  // being written (the text they would approve does not exist yet).
  if (!elig.eligible && approver && onlySelfClearing(elig.reasons) && !elig.reasons.some((r) => r.code === "article_incomplete")) {
    // A wait is not a failure (D-192): the person's act is recorded and carried out when the waits clear.
    const queued: QueuedPublish = { message: queuedMessage(mode, elig.reasons), reasons: elig.reasons.map((r) => r.message) };
    return {
      calendarId: item.id,
      queued,
      async check() {},
      async after() {
        await recordPublishRequest(db, item.id, approver, { mode: mode === "publish_now" ? "publish_now" : "schedule", publishAt: mode === "schedule" ? (next.publishedAt ?? null) : null, source, note: queued.message, reasons: elig.reasons.map((r) => r.code) });
      },
    };
  }
  if (!elig.eligible) {
    recordEditorialPublication(elig.verdict === "refuse" ? (elig.reasons.some((r) => r.code === "already_published") ? "duplicate" : "ineligible") : "held");
    countRefused("save", elig.reasons);
    await lifecycleNote(item.id, "publication", { actor: actor.label, reason: `Not ${mode === "publish_now" ? "published" : "scheduled"}: ${reasonsLine(elig.reasons, 900)}`, detail: { mode, reasons: elig.reasons.map((r) => r.code) }, db }).catch(() => undefined);
    throw new PostError(mode === "publish_now" ? "This calendar post cannot be published yet." : "This calendar post cannot be scheduled yet.", 409, elig.reasons.map((r) => r.message));
  }
  let published: { id: string; url: string } | null = null;
  return {
    calendarId: item.id,
    async check(tx, row) {
      // D-340: everything below commits with the save or not at all. The calendar row is locked so an approval, a
      // cancellation or a ban cannot land between this check and the save's commit.
      const [state] = rowsOf<{ current: boolean; text_now: string | null }>(
        await tx.execute(sql`select (${sql.raw(APPROVAL_CURRENT_SQL)}) as current, editorial_text_hash(c.post_id) as text_now from seo_editorial_calendar c left join post p on p.id = c.post_id where c.id = ${item.id} for update of c`),
      );
      if (opts.requestTextHash && state?.text_now !== opts.requestTextHash) {
        // D-354 (G-QC-4): a queued request publishes only the text its requester asked for, checked with the row locked.
        recordPublicationRefused("request", "request_text_changed");
        throw new PostError("The post's text changed after the publish request: ask again to publish this version.", 409, ["request_text_changed"]);
      }
      if (approver) {
        // The admin's save is the approval of exactly what this save stores (not of what is stored after it commits,
        // which a concurrent save could have changed).
        // KAN-184: publicationEligibility read the critical blockers of this text (requirement 3) just before.
        await recordApproval(tx, item.id, approver, source, null, { blockersChecked: true });
      } else if (settings.requireApproval && !item.git_self_approved && !state?.current) {
        recordPublicationRefused("save", "approval_stale");
        // D-223: an article pushed from Git with publish rights needs no approval (its author's push is the approval).
        throw new PostError("This save changes the post after it was approved, or its approver can no longer approve: save it as a draft and ask an admin to approve it again.", 409, ["approval_stale"]);
      }
      if (row.status === "published") {
        // The published attempt commits with the post, so a crash after the save never leaves a published calendar
        // post without one (publicationSweep then finishes the after-publish work).
        const url = await publicUrlOf(row);
        const trigger: PublicationTrigger = source === "review" ? "review" : "editor";
        const [r] = rowsOf<{ id: string }>(
          await tx.execute(sql`
            insert into seo_publications (calendar_id, post_id, attempt, trigger, requested_by, executor, status, published_at, public_url, post_version, eligibility, verification, finished_at)
            select ${item.id}, ${row.id}, coalesce(max(attempt), 0) + 1, ${trigger}, ${actor.label.slice(0, 200)}, 'web', 'published', now(), ${url}, ${row.version},
              ${JSON.stringify(eligibilityDetail(elig))}::jsonb, ${JSON.stringify({ state: "pending", attempts: 0, nextAt: new Date(Date.now() + VERIFY_DELAYS_MS[0]).toISOString() })}::jsonb, now()
            from seo_publications where calendar_id = ${item.id}
            on conflict do nothing returning id`),
        );
        if (r) {
          published = { id: r.id, url };
          await appendPublicationAudit(tx, { calendarId: item.id, event: "published", actor, publicationId: r.id, detail: { trigger, url, executor: "web" } });
        } else recordEditorialPublication("duplicate"); // the post's published attempt exists already
      }
    },
    async after(row) {
      if (row.status === "published") {
        // updatePost ran the caches, search engines and moks-rag already: the calendar item follows.
        if (published) await finishAfterPublish(db, { id: published.id, calendarId: item.id, url: published.url }, null, row, { postChangeDone: true });
        recordEditorialPublication("published");
      }
      await sync(item.id, actor.label, row.status === "published" ? `Published by ${actor.label}.` : `Scheduled by ${actor.label}.`, { source }, db);
    },
  };
}

// --- Publish requests (D-192) ----------------------------------------------------------------------------------------

export type PublishRequest = { by: string; at: string; mode: "publish_now" | "schedule"; publishAt: string | null; note: string | null };

/** Record a person's request to publish or schedule the item's post once its waits clear (calendarPublishGate). */
async function recordPublishRequest(db: Db, calendarId: string, actor: Actor, r: { mode: "publish_now" | "schedule"; publishAt: string | null; source: ApprovalSource; note: string; reasons: string[] }): Promise<void> {
  await db.execute(sql`
    update seo_editorial_calendar set publish_request_by = ${actor.id}, publish_request_by_label = ${actor.label.slice(0, 200)}, publish_request_at = now(),
      publish_request_mode = ${r.mode}, publish_request_publish_at = ${r.publishAt}, publish_request_source = ${r.source}, publish_request_note = ${r.note.slice(0, 500)},
      publish_request_text_hash = editorial_text_hash(post_id),
      publication_cancelled_by = null, publication_cancelled_at = null, publication_cancelled_reason = null, updated_at = now()
    where id = ${calendarId}`);
  await audit(actor, "seo.calendar.publish_requested", calendarId, { mode: r.mode, publishAt: r.publishAt, reasons: r.reasons }, { db });
  await notePublicationAudit(db, { calendarId, event: "publish_requested", actor, detail: { mode: r.mode, publishAt: r.publishAt, reasons: r.reasons } });
  recordEditorialPublication("waiting");
  await lifecycleNote(calendarId, "publication", { actor: actor.label, reason: `${r.mode === "publish_now" ? "Publish" : "Schedule"} requested by ${actor.label}: ${r.note}`, detail: { request: r.mode, reasons: r.reasons }, db }).catch(() => undefined);
}

async function clearPublishRequest(db: Db, calendarId: string): Promise<void> {
  await db.execute(sql`
    update seo_editorial_calendar set publish_request_by = null, publish_request_by_label = null, publish_request_at = null, publish_request_mode = null,
      publish_request_publish_at = null, publish_request_source = null, publish_request_note = null, publish_request_text_hash = null
    where id = ${calendarId} and publish_request_at is not null`);
}

/** The item's pending request, if any. */
export async function publishRequestOf(calendarId: string, db?: Db): Promise<PublishRequest | null> {
  db ??= await getDb();
  const [r] = rowsOf<{ by: string | null; at: string | null; mode: "publish_now" | "schedule"; publish_at: string | null; note: string | null }>(
    await db.execute(sql`select publish_request_by_label as by, publish_request_at as at, publish_request_mode as mode, publish_request_publish_at as publish_at, publish_request_note as note from seo_editorial_calendar where id = ${calendarId}`),
  );
  if (!r?.at) return null;
  return { by: r.by ?? "a person", at: new Date(r.at).toISOString(), mode: r.mode, publishAt: r.publish_at ? new Date(r.publish_at).toISOString() : null, note: r.note };
}

/**
 * The review queue's new-article draft whose Approve & publish was queued (publishNewArticle: status "scheduled" with no
 * time): published with the post, or set aside with the reason when the request is withdrawn.
 */
async function settleReviewDraft(db: Db, postId: string, outcome: { published: true; version: number } | { published: false; reason: string }): Promise<void> {
  if (outcome.published) {
    await db.execute(sql`
      update seo_drafts set status = 'published', published_version = ${outcome.version}, substantive = true,
        verification = ${JSON.stringify({ state: "pending", attempts: 0 })}::jsonb, updated_at = now()
      where article_id = ${postId} and kind = 'new_article' and status = 'scheduled' and scheduled_for is null`);
  } else {
    await db.execute(sql`
      update seo_drafts set status = 'superseded', failure_reason = ${`Approve & publish was withdrawn: ${outcome.reason}. The article's text is in its post: publish it from the editor or the calendar.`.slice(0, 1000)}, updated_at = now()
      where article_id = ${postId} and kind = 'new_article' and status = 'scheduled' and scheduled_for is null`);
  }
}

async function withdrawRequest(db: Db, calendarId: string, postId: string | null, by: string, why: string, actor: string): Promise<void> {
  await clearPublishRequest(db, calendarId);
  if (postId) await settleReviewDraft(db, postId, { published: false, reason: why });
  await audit({ id: null, label: actor }, "seo.calendar.publish_request_withdrawn", calendarId, { requestedBy: by, reason: why.slice(0, 1000) }, { db });
  await notePublicationAudit(db, { calendarId, event: "publish_request_withdrawn", actor: { label: actor }, detail: { requestedBy: by, reason: why.slice(0, 1000) } });
  await lifecycleNote(calendarId, "publication", { actor, reason: `The publish request by ${by} was withdrawn: ${why}`.slice(0, 1000), db }).catch(() => undefined);
}

/** The setting-row key that holds one request while a replica carries it out (tick-claim.ts claimWork). */
export const PUBLISH_REQUEST_CLAIM_PREFIX = "editorial_publish_request_claim:";
/** A holder that died is overtaken after this long; carrying out one request takes seconds. */
const PUBLISH_REQUEST_CLAIM_STALE_SECONDS = 300;

/**
 * The publish tick's side of D-192: every pending request is checked again with publicationEligibility() in the mode the
 * person asked for and with them as the approver. Eligible → carried out in their name through the same save as their
 * button (publishPost, which checks eligibility once more); still waiting only for what clears on its own → it waits;
 * anything else (a hold, a refusal, a wait that needs someone, the person no longer an admin) → withdrawn with the
 * reasons, which the item's history shows. A request never publishes what the checks would not.
 */
export async function publishRequestsTick(now = new Date(), opts: { db?: Db } = {}): Promise<{ done: number; waiting: number; withdrawn: number; skipped: number }> {
  const db = opts.db ?? (await getDb());
  const out = { done: 0, waiting: 0, withdrawn: 0, skipped: 0 };
  const rows = rowsOf<{ id: string; post_id: string | null; asked_at: string; by: string | null; by_label: string | null; mode: "publish_now" | "schedule"; publish_at: string | null; source: ApprovalSource | null; note: string | null; text_hash: string | null; text_now: string | null; email: string | null; role: string | null; banned: boolean }>(
    await db.execute(sql`
      select c.id, c.post_id, c.publish_request_at::text as asked_at, c.publish_request_by as by, c.publish_request_by_label as by_label, c.publish_request_mode as mode, c.publish_request_publish_at as publish_at,
        c.publish_request_source as source, c.publish_request_note as note, c.publish_request_text_hash as text_hash, editorial_text_hash(c.post_id) as text_now,
        u.email, u.role, coalesce(u.banned, false) as banned
      from seo_editorial_calendar c left join "user" u on u.id = c.publish_request_by
      where c.publish_request_at is not null order by c.publish_request_at limit 20`),
  );
  if (!rows.length) return out;
  const settings = await getEditorialSettings();
  const { claimWork, releaseClaim } = await import("../tick-claim");
  for (const r of rows) {
    const by = r.by_label ?? "a person";
    // D-340: a person banned since they asked can no longer approve, whatever their role says.
    const actor = r.by && r.email && r.role && !r.banned ? ({ id: r.by, role: r.role, label: r.email } as Actor) : null;
    // Phase 01 follow-up (G-RUN-6): one replica at a time carries out a request. Another worker (a second pod during a
    // rolling update) skips it while it is held, and the request is read again once held, because the holder before may
    // have carried it out or withdrawn it after this tick's list was read.
    const claimKey = `${PUBLISH_REQUEST_CLAIM_PREFIX}${r.id}`;
    if (!(await claimWork(db, claimKey, PUBLISH_REQUEST_CLAIM_STALE_SECONDS))) {
      out.skipped++;
      continue;
    }
    try {
      const [still] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_editorial_calendar where id = ${r.id} and publish_request_at = ${r.asked_at}::timestamptz`));
      if (!still) {
        out.skipped++;
        continue;
      }
      if (!canApprove(actor)) {
        await withdrawRequest(db, r.id, r.post_id, by, `${by} can no longer approve publications.`, AUTOMATION);
        out.withdrawn++;
        continue;
      }
      // D-354 (G-QC-4): the request approved the text as it was when it was made. A request from before the binding
      // (no hash) keeps the old behaviour; images that finished meanwhile do not change the text hash.
      if (r.text_hash && r.text_hash !== r.text_now) {
        await withdrawRequest(db, r.id, r.post_id, by, `The post's text changed after ${by} asked to publish it: ask again to publish this version.`, AUTOMATION);
        out.withdrawn++;
        continue;
      }
      const elig = await publicationEligibility(r.id, { mode: r.mode, now, db, settings, approver: actor });
      if (!elig.eligible) {
        if (onlySelfClearing(elig.reasons)) {
          const note = queuedMessage(r.mode, elig.reasons);
          if (note !== r.note) await db.execute(sql`update seo_editorial_calendar set publish_request_note = ${note} where id = ${r.id}`);
          out.waiting++;
        } else {
          countRefused("request", elig.reasons);
          await withdrawRequest(db, r.id, r.post_id, by, reasonsLine(elig.reasons, 900), AUTOMATION);
          out.withdrawn++;
        }
        continue;
      }
      // Its time may have passed while it waited: then it is scheduled a little ahead, as Retry does.
      const asked = r.publish_at ? Date.parse(r.publish_at) : NaN;
      const at = r.mode === "publish_now" ? now : new Date(Number.isFinite(asked) && asked > now.getTime() + MIN_LEAD_MS ? asked : now.getTime() + MIN_LEAD_MS + 5_000);
      let saved;
      try {
        saved = await publishPost(actor, r.post_id!, { publishedAt: at.toISOString() }, { approvalSource: r.source ?? "editor", requestTextHash: r.text_hash }, now);
      } catch (e) {
        if (!(e instanceof PostError)) throw e;
        await withdrawRequest(db, r.id, r.post_id, by, [e.message, ...(e.issues ?? [])].join(" · ").slice(0, 900), AUTOMATION);
        out.withdrawn++;
        continue;
      }
      if (saved.queued) {
        out.waiting++; // a wait came back between the two checks: the request stays
        continue;
      }
      await clearPublishRequest(db, r.id);
      if (saved.status === "scheduled") {
        await db.execute(sql`update seo_editorial_calendar set schedule_origin = 'person', scheduled_by = ${actor.id}, publish_attempts = 0, next_publish_at = null, last_publish_error = null, updated_at = now() where id = ${r.id}`);
        await moveTo(r.id, "scheduled", { actor: actor.label, db, note: null, detail: { publishAt: at.toISOString(), request: true } });
      } else {
        await settleReviewDraft(db, saved.id, { published: true, version: saved.version });
      }
      await lifecycleNote(r.id, "publication", { actor: actor.label, reason: saved.status === "published" ? `Published as ${by} asked, once its waits cleared.` : `Scheduled for ${at.toISOString()} as ${by} asked, once its waits cleared.`, detail: { request: r.mode }, db }).catch(() => undefined);
      out.done++;
    } catch (err) {
      log.warn("a publish request was not carried out; it is tried again on the next tick", { operation: "editorial_publish", err });
    } finally {
      await releaseClaim(db, claimKey).catch((err) => log.warn("publish request claim not released; it lapses on its own", { operation: "editorial_publish", err }));
    }
  }
  if (out.done || out.withdrawn) log.info("publish requests", { operation: "editorial_publish", ...out });
  return out;
}

/** A person's Publish now on the calendar's Pipeline (D-192): published, or queued when it only waits for what clears on its own. */
export async function publishNow(calendarId: string, actor: Actor, opts: { db?: Db; now?: Date } = {}): Promise<{ lifecycle: LifecycleView; queued: QueuedPublish | null }> {
  requireApprover(actor, "publish");
  const db = opts.db ?? (await getDb());
  const now = opts.now ?? new Date();
  const { derived, row } = await itemOrThrow(calendarId, db);
  if (!row.post_id) throw new PublicationError("There is no draft post to publish yet.", 409);
  if (derived.publication === "published") throw new LifecycleError("This article is already published.");
  let saved;
  try {
    saved = await publishPost(actor, row.post_id, { publishedAt: now.toISOString() }, { approvalSource: "approve" }, now);
  } catch (e) {
    if (e instanceof PostError) throw new PublicationError(`Not published: ${e.message}`, e.status === 409 ? 409 : 400, "ineligible", e.issues);
    throw e;
  }
  return { lifecycle: (await lifecycleOf(calendarId, db))!, queued: saved.queued ?? null };
}

/** A person withdraws a pending publish request (theirs or anyone's): nothing is published by it. */
export async function withdrawPublishRequest(calendarId: string, actor: Actor, opts: { db?: Db } = {}): Promise<LifecycleView> {
  requireApprover(actor, "withdraw a publish request");
  const db = opts.db ?? (await getDb());
  const request = await publishRequestOf(calendarId, db);
  if (!request) throw new LifecycleError("There is no publish request to withdraw.");
  const { row } = await itemOrThrow(calendarId, db);
  await withdrawRequest(db, calendarId, row.post_id, request.by, `withdrawn by ${actor.label}`, actor.label);
  return (await lifecycleOf(calendarId, db))!;
}

// --- The publish tick (posts.ts publishDuePosts) ---------------------------------------------------------------------

export type DueResult = { published: boolean; outcome: "published" | "dispatched" | "waiting" | "held" | "refused" | "failed" | "skipped"; publicationId?: string };
type DispatchDeps = { start?: (publicationId: string) => Promise<{ run_id?: string; existing?: boolean }>; inline?: boolean };

/**
 * One due calendar post: not eligible → it waits (stays scheduled, the calendar says why), is held (back to draft
 * with the reasons, as D-148 did) or is refused (back to draft: already published elsewhere, cancelled). Eligible → an
 * attempt is recorded and publish_flow publishes it; the web app does when the agent is off, cannot be reached, or
 * did not pick the previous attempt up.
 */
export async function publishDue(item: DueCalendarItem, before: PostRow, now = new Date(), deps: DispatchDeps = {}): Promise<DueResult> {
  const db = await getDb();
  const settings = await getEditorialSettings();
  const elig = await publicationEligibility(item.id, { mode: "publish", now, db, settings });
  if (!elig.eligible) {
    countRefused("tick", elig.reasons);
    return notEligible(db, item, elig);
  }
  const trigger: PublicationTrigger = item.attempts > 0 ? "retry" : "schedule";
  let pub: Publication | null = null;
  try {
    const [r] = rowsOf<Row>(
      await db.execute(sql`
        insert into seo_publications (calendar_id, post_id, attempt, trigger, requested_by, executor, status, lease_until, eligibility)
        select ${item.id}, ${before.id}, coalesce(max(attempt), 0) + 1, ${trigger}, ${item.origin === "automation" ? AUTOMATION : "scheduler"}, 'web', 'pending',
          ${new Date(now.getTime() + PENDING_LEASE_MS).toISOString()}, ${JSON.stringify(eligibilityDetail(elig))}::jsonb
        from seo_publications where calendar_id = ${item.id}
        returning *`),
    );
    pub = r ? toPublication(r) : null;
  } catch (err) {
    if (uniqueViolation(err)) return { published: false, outcome: "skipped" }; // another replica recorded it first
    throw err;
  }
  if (!pub) return { published: false, outcome: "skipped" };
  await db.execute(sql`update seo_editorial_calendar set pipeline_note = null where id = ${item.id} and pipeline_note is not null`);
  if (!(await runInline(db, item.id, deps))) {
    try {
      const start = deps.start ?? (async (id: string) => (await import("../seo-agent/client")).startPublication(id));
      const r = await start(pub.id);
      await db.execute(sql`update seo_publications set executor = 'flow', run_id = ${r.run_id ?? null}, updated_at = now() where id = ${pub.id} and status = 'pending'`);
      log.info("calendar publication handed to publish_flow", { operation: "editorial_publish", outcome: "dispatched" });
      await sync(item.id, AUTOMATION, "Publishing: handed to publish_flow.", { publicationId: pub.id, runId: r.run_id ?? null }, db);
      return { published: false, outcome: "dispatched", publicationId: pub.id };
    } catch (err) {
      log.warn("publish_flow not started; the web app publishes", { operation: "editorial_publish", outcome: "inline", err });
    }
  }
  const claim = await claimPublication(pub.id, { now, db });
  if (!claim.claimed) return { published: false, outcome: "skipped", publicationId: pub.id };
  try {
    await publishClaimed(pub.id, { now, db, before });
    return { published: true, outcome: "published", publicationId: pub.id };
  } catch (err) {
    if (err instanceof PublicationError) return { published: false, outcome: err.code === "duplicate" ? "refused" : "skipped", publicationId: pub.id };
    return { published: false, outcome: "failed", publicationId: pub.id };
  }
}

/** Whether this attempt runs in the web app: the agent is off, or it did not pick the previous attempt up. */
async function runInline(db: Db, calendarId: string, deps: DispatchDeps): Promise<boolean> {
  if (deps.inline) return true;
  if (deps.start) return false;
  const { orchestrator } = await import("../seo-agent/endpoint");
  if ((await orchestrator()) === "legacy") return true;
  const [last] = rowsOf<{ error_type: string | null }>(
    await db.execute(sql`select error_type from seo_publications where calendar_id = ${calendarId} and status in ('failed', 'cancelled') order by created_at desc limit 1`),
  );
  return last?.error_type === "lost";
}

async function notEligible(db: Db, item: DueCalendarItem, elig: Eligibility): Promise<DueResult> {
  const line = reasonsLine(elig.reasons);
  if (elig.verdict === "wait") {
    const changed = rowsOf<{ id: string }>(await db.execute(sql`update seo_editorial_calendar set pipeline_note = ${line} where id = ${item.id} and pipeline_note is distinct from ${line} returning id`));
    if (changed.length) {
      recordEditorialPublication("waiting");
      // A wait can be a change no pipeline state shows (an edit made the approval stale): the fields follow now.
      const moved = await syncLifecycle([item.id], { actor: AUTOMATION, reason: `Due, waiting: ${line}`, detail: { reasons: elig.reasons.map((r) => r.code) }, db }).catch(() => []);
      if (!moved.some((c) => c.field === "publication")) await lifecycleNote(item.id, "publication", { actor: AUTOMATION, reason: `Due, waiting: ${line}`, detail: { reasons: elig.reasons.map((r) => r.code) }, db });
    }
    return { published: false, outcome: "waiting" };
  }
  // hold or refuse: the post goes back to draft, never out half-ready or twice.
  const [post] = rowsOf<{ author_id: string }>(await db.execute(sql`select author_id from post where id = ${item.postId}`));
  const actor = await automationActor(db, [item.ownerId, post?.author_id]);
  await updatePost(actor, item.postId, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
  await db.execute(sql`update seo_editorial_calendar set schedule_origin = case when schedule_origin = 'automation' then null else schedule_origin end, updated_at = now() where id = ${item.id}`);
  const duplicate = elig.reasons.some((r) => r.code === "already_published");
  if (elig.verdict === "hold") {
    await moveTo(item.id, "validation_failed", { actor: AUTOMATION, db, note: `Not published at its time: ${line}`.slice(0, 1000), detail: { issues: elig.reasons.map((r) => r.message).slice(0, 20) } });
    await audit({ id: null, label: AUTOMATION }, "seo.calendar.publish_held", item.id, { postId: item.postId, issues: elig.reasons.map((r) => r.message).slice(0, 20) }, { db });
    const { recordEditorialPublishHeld } = await import("../metrics");
    recordEditorialPublishHeld();
    recordEditorialPublication("held");
  } else {
    await db.execute(sql`update seo_editorial_calendar set pipeline_note = ${`Not published: ${line}`.slice(0, 1000)} where id = ${item.id}`);
    await audit({ id: null, label: AUTOMATION }, "seo.calendar.publish_refused", item.id, { postId: item.postId, reasons: elig.reasons.map((r) => r.code) }, { db });
    recordEditorialPublication(duplicate ? "duplicate" : "ineligible");
  }
  await sync(item.id, AUTOMATION, `Not published at its time: ${line}`, { reasons: elig.reasons.map((r) => r.code) }, db);
  return { published: false, outcome: elig.verdict === "hold" ? "held" : "refused" };
}

// --- Claim, publish, verify (the web app's own steps and publish_flow's callbacks) -------------------------------

export type ClaimResult = { claimed: boolean; status: PublicationStatus; publication: Publication; reasons?: string[]; replayed?: boolean };

async function cancelIneligible(db: Db, id: string, calendarId: string, elig: Eligibility, actor: string): Promise<void> {
  await db.execute(sql`
    update seo_publications set status = 'cancelled', error_type = 'ineligible', error = ${reasonsLine(elig.reasons)}, eligibility = ${JSON.stringify(eligibilityDetail(elig))}::jsonb,
      lease_until = null, finished_at = now(), updated_at = now()
    where id = ${id} and status in ('pending', 'claimed')`);
  recordEditorialPublication("ineligible");
  await sync(calendarId, actor, `Not published: ${reasonsLine(elig.reasons, 900)}`, { publicationId: id }, db);
}

/**
 * Claim a pending attempt (publish_flow's first step, or the web app's own): eligibility again, then pending →
 * claimed with a lease. A cancelled, expired or already claimed attempt is not claimed, with one exception (D-340):
 * the run that holds the claim asks again (its first answer was lost) while its lease runs: it is told it holds it,
 * and the lease is extended. Any other run, or the same run after its lease ran out, is refused.
 */
export async function claimPublication(id: string, opts: { runId?: string | null; now?: Date; db?: Db } = {}): Promise<ClaimResult> {
  const db = opts.db ?? (await getDb());
  const now = opts.now ?? new Date();
  const pub = await getPublication(id, db);
  if (!pub) throw new PublicationError("Publication attempt not found.", 404, "not_found");
  if (pub.status === "claimed" && opts.runId && pub.runId === opts.runId && pub.leaseUntil && Date.parse(pub.leaseUntil) >= now.getTime()) {
    const [again] = rowsOf<Row>(
      await db.execute(sql`
        update seo_publications set lease_until = ${new Date(now.getTime() + CLAIM_LEASE_MS).toISOString()}, updated_at = now()
        where id = ${id} and status = 'claimed' and run_id = ${opts.runId} and lease_until >= ${now.toISOString()} returning *`),
    );
    if (again) {
      log.info("publication claim asked again by its run; it holds it", { operation: "editorial_publish", outcome: "claim_replayed" });
      return { claimed: true, status: "claimed", publication: toPublication(again), replayed: true };
    }
    const cur = (await getPublication(id, db))!;
    return { claimed: false, status: cur.status, publication: cur };
  }
  if (pub.status !== "pending") return { claimed: false, status: pub.status, publication: pub };
  if (pub.leaseUntil && Date.parse(pub.leaseUntil) < now.getTime()) {
    await db.execute(sql`update seo_publications set status = 'failed', error_type = 'lost', error = 'Not claimed in time.', lease_until = null, finished_at = now(), updated_at = now() where id = ${id} and status = 'pending'`);
    recordEditorialPublication("lost");
    return { claimed: false, status: "failed", publication: (await getPublication(id, db))! };
  }
  const actor = opts.runId ? "publish_flow" : "scheduler";
  const elig = await publicationEligibility(pub.calendarId, { mode: "publish", now, db, publicationId: id });
  if (!elig.eligible || elig.postId !== pub.postId) {
    countRefused("tick", elig.reasons);
    await cancelIneligible(db, id, pub.calendarId, elig, actor);
    return { claimed: false, status: "cancelled", publication: (await getPublication(id, db))!, reasons: elig.reasons.map((r) => r.message) };
  }
  const [r] = rowsOf<Row>(
    await db.execute(sql`
      update seo_publications set status = 'claimed', claimed_at = now(), lease_until = ${new Date(now.getTime() + CLAIM_LEASE_MS).toISOString()},
        run_id = coalesce(${opts.runId ?? null}, run_id), executor = ${opts.runId ? "flow" : pub.executor}, eligibility = ${JSON.stringify(eligibilityDetail(elig))}::jsonb, updated_at = now()
      where id = ${id} and status = 'pending' returning *`),
  );
  if (!r) {
    const cur = (await getPublication(id, db))!;
    return { claimed: false, status: cur.status, publication: cur };
  }
  await sync(pub.calendarId, actor, "Publishing.", { publicationId: id, attempt: pub.attempt }, db);
  return { claimed: true, status: "claimed", publication: toPublication(r) };
}

export type PublishResult = { status: "published"; publicationId: string; publicUrl: string; publishedAt: string; version: number; replayed?: boolean };

/**
 * Publish a claimed attempt: eligibility once more, then the post (scheduled → published at the version read), its
 * revision, its audit entry and the attempt (claimed → published, with the public URL) in one transaction. Inside that
 * transaction (D-340) the calendar row is locked and checked again: not dropped or cancelled, and, when approval is
 * required, approved by a current admin for exactly the content being published — an edit, a revoked approval or a
 * ban that landed after the eligibility check is caught there, and nothing is published. Asked again for an attempt
 * that published, it returns that result (a retried request after a lost response) and finishes any after-publish
 * work that did not complete. `runId`: the run that holds the claim; another run is refused.
 */
export async function publishClaimed(id: string, opts: { now?: Date; db?: Db; before?: PostRow; runId?: string | null } = {}): Promise<PublishResult> {
  const db = opts.db ?? (await getDb());
  const now = opts.now ?? new Date();
  const pub = await getPublication(id, db);
  if (!pub) throw new PublicationError("Publication attempt not found.", 404, "not_found");
  if (opts.runId && pub.runId && pub.runId !== opts.runId) throw new PublicationError("Another run holds this publication attempt.", 409, "not_claimed");
  if (pub.status === "published") {
    if (!pub.afterPublishAt) await finishAfterPublishOf(db, pub).catch((err) => log.warn("after-publish work not finished on replay", { operation: "editorial_publish", err }));
    return { status: "published", publicationId: id, publicUrl: pub.publicUrl ?? "", publishedAt: pub.publishedAt ?? "", version: pub.postVersion ?? 0, replayed: true };
  }
  if (pub.status !== "claimed") throw new PublicationError(`This publication attempt is ${pub.status}.`, 409, "not_claimed");
  const settings = await getEditorialSettings();
  const actor = pub.executor === "flow" ? "publish_flow" : "scheduler";
  const elig = await publicationEligibility(pub.calendarId, { mode: "publish", now, db, settings, publicationId: id });
  if (!elig.eligible || elig.postId !== pub.postId) {
    countRefused("tick", elig.reasons);
    await cancelIneligible(db, id, pub.calendarId, elig, actor);
    throw new PublicationError(`Not published: ${reasonsLine(elig.reasons)}`, 409, "ineligible", elig.reasons.map((r) => r.message));
  }
  const [before] = opts.before && opts.before.id === pub.postId ? [opts.before] : await db.select().from(schema.post).where(eq(schema.post.id, pub.postId));
  if (!before) throw new PublicationError("The post does not exist.", 404, "not_found");
  const [item] = rowsOf<{ schedule_origin: string | null }>(await db.execute(sql`select schedule_origin from seo_editorial_calendar where id = ${pub.calendarId}`));
  let url = "";
  let row: PostRow | undefined;
  try {
    row = await publishScheduledPost(before, {
      auditActor: { id: null, label: actor },
      auditDetail: { calendarItem: pub.calendarId, origin: item?.schedule_origin ?? "person", publicationId: id, attempt: pub.attempt },
      inTransaction: async (tx, updated) => {
        // The content being published is the content checked here (the hash ignores status and version).
        const [c] = rowsOf<{ post_id: string | null; status: string; cancelled: boolean; git_self_approved: boolean; approved: boolean }>(
          await tx.execute(sql`
            select c.post_id, c.status, c.publication_cancelled_at is not null as cancelled, coalesce(${sql.raw(GIT_SELF_APPROVED_SQL)}, false) as git_self_approved, (${sql.raw(APPROVAL_CURRENT_SQL)}) as approved
            from seo_editorial_calendar c left join post p on p.id = c.post_id where c.id = ${pub.calendarId} for update of c`),
        );
        if (!c || c.post_id !== updated.id || c.status === "dropped" || c.cancelled) throw new PublicationError("The calendar item was cancelled or dropped while it was being published.", 409, "withdrawn");
        if (settings.requireApproval && !c.git_self_approved && !c.approved)
          throw new PublicationError("The approval no longer covers this post (it was edited after the approval, or the approver can no longer approve).", 409, "approval_stale");
        url = await publicUrlOf(updated);
        const verification: Verification = { state: "pending", attempts: 0, nextAt: pub.executor === "web" ? new Date(now.getTime() + VERIFY_DELAYS_MS[0]).toISOString() : null };
        const done = rowsOf<{ id: string }>(
          await tx.execute(sql`
            update seo_publications set status = 'published', published_at = now(), public_url = ${url}, post_version = ${updated.version}, lease_until = null,
              verification = ${JSON.stringify(verification)}::jsonb, finished_at = now(), updated_at = now()
            where id = ${id} and status = 'claimed' returning id`),
        );
        if (!done.length) throw new PublicationError("This publication attempt is no longer claimed.", 409, "not_claimed");
        // D-354: the immutable record commits with the publication or not at all.
        await appendPublicationAudit(tx, { calendarId: pub.calendarId, event: "published", actor: { label: actor }, publicationId: id, detail: { trigger: pub.trigger, executor: pub.executor, attempt: pub.attempt, url } });
      },
    });
  } catch (err) {
    if (err instanceof PublicationError && (err.code === "withdrawn" || err.code === "approval_stale")) {
      // Nothing was published (the transaction rolled back): the attempt ends with why, and the item waits for a person.
      await db.execute(sql`update seo_publications set status = 'cancelled', error_type = 'ineligible', error = ${err.message}, lease_until = null, finished_at = now(), updated_at = now() where id = ${id} and status = 'claimed'`);
      recordEditorialPublication("ineligible");
      log.warn("calendar post not published: refused inside the publish transaction", { operation: "editorial_publish", outcome: err.code });
      await notePublicationAudit(db, { calendarId: pub.calendarId, event: "publish_refused", actor: { label: actor }, publicationId: id, detail: { reason: err.code, message: err.message } });
      await sync(pub.calendarId, actor, `Not published: ${err.message}`, { publicationId: id, reason: err.code }, db);
      throw err;
    }
    if (err instanceof PublicationError) throw err;
    if (uniqueViolation(err)) {
      await db.execute(sql`update seo_publications set status = 'cancelled', error_type = 'duplicate', error = 'This post is already published.', lease_until = null, finished_at = now(), updated_at = now() where id = ${id} and status = 'claimed'`);
      recordEditorialPublication("duplicate");
      throw new PublicationError("This post is already published.", 409, "duplicate");
    }
    await failPublication(id, err, now, db);
    throw err;
  }
  if (!row) {
    // Not scheduled any more, or edited since it was read: nothing was published; the next tick looks again.
    await db.execute(sql`update seo_publications set status = 'cancelled', error_type = 'ineligible', error = 'The post changed while it was being published.', lease_until = null, finished_at = now(), updated_at = now() where id = ${id} and status = 'claimed'`);
    recordEditorialPublication("ineligible");
    await sync(pub.calendarId, actor, "Not published: the post changed while it was being published.", { publicationId: id }, db);
    throw new PublicationError("The post changed while it was being published.", 409, "changed");
  }
  // Live from here on: what follows never counts as a failed publish. It is recorded as done, or reconciled later.
  await finishAfterPublish(db, { id, calendarId: pub.calendarId, url }, before, row);
  recordEditorialPublication("published");
  log.info("calendar post published", { operation: "editorial_publish", outcome: "published", executor: pub.executor });
  await sync(pub.calendarId, actor, `Published at ${url}.`, { publicationId: id, attempt: pub.attempt, url }, db);
  return { status: "published", publicationId: id, publicUrl: url, publishedAt: now.toISOString(), version: row.version };
}

// --- After-publish work (D-340) ------------------------------------------------------------------------------------

/** After this many tries the after-publish work stops being retried by the sweep; the attempt keeps its last error. */
export const AFTER_PUBLISH_MAX_ATTEMPTS = 5;
/** The sweep leaves the publishing run this long to finish the after-publish work itself. */
export const AFTER_PUBLISH_GRACE_MS = 2 * 60_000;

/**
 * What follows a published attempt: the calendar item moves to Published with the public URL, and (unless the caller
 * ran it already, as updatePost does) the caches, Cloudflare, moks-rag and IndexNow. Recorded on the attempt as done
 * (after_publish_at) or with its error, so a run that died after the publish, or a retried publish that replayed its
 * result, is finished later by the sweep. Every step is idempotent, so a repeat is harmless. Never throws.
 */
async function finishAfterPublish(db: Db, p: { id: string; calendarId: string; url: string }, before: PostRow | null, row: PostRow, opts: { postChangeDone?: boolean } = {}): Promise<boolean> {
  const errors: string[] = [];
  const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);
  try {
    await calendarPublished(row.id);
  } catch (err) {
    errors.push(`calendar item: ${message(err)}`);
  }
  try {
    if (p.url) await db.execute(sql`update seo_editorial_calendar set publication_url = ${p.url} where id = ${p.calendarId} and publication_url is distinct from ${p.url}`);
  } catch (err) {
    errors.push(`public URL: ${message(err)}`);
  }
  if (!opts.postChangeDone) {
    try {
      await afterPostChange(before, row);
    } catch (err) {
      errors.push(`caches and search engines: ${message(err)}`);
    }
  }
  try {
    if (errors.length) {
      const error = errors.join(" · ").slice(0, 1000);
      await db.execute(sql`update seo_publications set after_publish_error = ${error}, after_publish_attempts = after_publish_attempts + 1, updated_at = now() where id = ${p.id} and after_publish_at is null`);
      log.warn("after-publish work not finished; the editorial tick tries again", { operation: "editorial_publish", outcome: "after_publish_failed", error });
      await notePublicationAudit(db, { calendarId: p.calendarId, event: "follow_up_failed", actor: { label: AUTOMATION }, publicationId: p.id, detail: { error } });
      return false;
    }
    const finished = rowsOf<{ id: string }>(
      await db.execute(sql`update seo_publications set after_publish_at = now(), after_publish_error = null, after_publish_attempts = after_publish_attempts + 1, updated_at = now() where id = ${p.id} and after_publish_at is null returning id`),
    );
    // Once per attempt: a replay or a duplicate callback that finds the work done records nothing new.
    if (finished.length) await notePublicationAudit(db, { calendarId: p.calendarId, event: "follow_up_done", actor: { label: AUTOMATION }, publicationId: p.id });
    return true;
  } catch (err) {
    log.warn("after-publish outcome not recorded", { operation: "editorial_publish", err });
    return false;
  }
}

/** finishAfterPublish for a published attempt read back from the database (a replay, the sweep). */
async function finishAfterPublishOf(db: Db, pub: Publication): Promise<boolean> {
  const [row] = await db.select().from(schema.post).where(eq(schema.post.id, pub.postId));
  if (!row || row.status !== "published") {
    // Taken off the site since (or deleted): nothing to follow any more.
    await db.execute(sql`update seo_publications set after_publish_at = now(), after_publish_error = ${"The post is no longer published; nothing to finish."}, updated_at = now() where id = ${pub.id} and after_publish_at is null`);
    return true;
  }
  // The run that published knew the scheduled row; the change readers see is the same (scheduled → published).
  const before: PostRow = { ...row, status: "scheduled" };
  return finishAfterPublish(db, { id: pub.id, calendarId: pub.calendarId, url: pub.publicUrl ?? "" }, before, row);
}

/**
 * An attempt failed with an error (not a check): it is marked failed and the item waits longer before each next
 * attempt; after MAX_PUBLISH_ATTEMPTS the post goes back to draft and the item to publish_failed (publishing.ts).
 */
export async function failPublication(id: string, error: unknown, now = new Date(), db?: Db): Promise<boolean> {
  db ??= await getDb();
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  const [r] = rowsOf<{ calendar_id: string; post_id: string }>(
    await db.execute(sql`
      update seo_publications set status = 'failed', error_type = 'publish', error = ${message}, lease_until = null, finished_at = now(), updated_at = now()
      where id = ${id} and status in ('pending', 'claimed') returning calendar_id, post_id`),
  );
  if (!r) return false;
  const item = (await dueCalendarItems([r.post_id])).get(r.post_id);
  if (item) await calendarPublishFailed(item, error, now).catch((err) => log.warn("publish failure not recorded", { operation: "editorial_publish", err }));
  recordEditorialPublication("failed");
  await sync(r.calendar_id, AUTOMATION, `Publishing failed: ${message}`, { publicationId: id }, db);
  return true;
}

export type VerifyDeps = { fetcher?: import("../seo-intel/crawler").PageFetcher; now?: Date };

/** The page's meta description and Open Graph title: present, and the post's own SEO description when it has one. */
function metadataCheck(html: string, seoDescription: string | null): { key: string; ok: boolean; detail: string } {
  const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
  const meta = /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(html);
  const description = decode(meta?.[1] ?? meta?.[2] ?? "");
  const og = /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i.test(html);
  const problems: string[] = [];
  if (!description) problems.push("no meta description");
  else if (seoDescription?.trim() && description !== seoDescription.trim()) problems.push(`meta description "${description.slice(0, 80)}" is not the post's SEO description`);
  if (!og) problems.push("no og:title");
  return { key: "metadata", ok: problems.length === 0, detail: problems.length ? problems.join("; ") : `meta description "${description.slice(0, 80)}", og:title present` };
}

/**
 * Check the live page of a published attempt: HTTP 200, the canonical URL (the post's own canonical override when it
 * has one), indexable, the title, the meta description and og:title, valid JSON-LD and its structured data. The result
 * is stored on the attempt. The final failed check audits it and alerts the admins; the post stays published (a person
 * decides). `final`: no further attempt follows.
 */
export async function verifyPublication(id: string, opts: VerifyDeps & { attempt: number; final: boolean; by?: string }): Promise<Verification> {
  const db = await getDb();
  const now = opts.now ?? new Date();
  const [r] = rowsOf<Row>(
    await db.execute(sql`
      select sp.id, sp.calendar_id, sp.post_id, sp.post_version, sp.status, sp.executor, p.collection, p.slug, p.title, p.seo_title, p.seo_description, p.body, p.custom_json_ld, p.members_only, p.preview_percent, p.canonical_url
      from seo_publications sp join post p on p.id = sp.post_id where sp.id = ${id}`),
  );
  if (!r) throw new PublicationError("Publication attempt not found.", 404, "not_found");
  if (r.status !== "published") throw new PublicationError("Only a published attempt can be checked.", 409, "not_published");
  const [{ verifyHtml, expectedStructured, loopbackFetcher }, { effectiveTitle }, { safeFetcher }, { getSeoSettings }, { siteOrigin }] = await Promise.all([
    import("../seo-intel/publish"),
    import("../seo-intel/changeset"),
    import("../seo-intel/crawler"),
    import("../seo-intel/settings"),
    import("../seo-intel/urls"),
  ]);
  const origin = siteOrigin();
  const url = `${origin.origin}/${String(r.collection)}/${String(r.slug)}`;
  const canonical = (r.canonical_url as string | null)?.trim() || url;
  const s = await getSeoSettings();
  const fetcher = opts.fetcher ?? loopbackFetcher() ?? safeFetcher(origin, { timeoutMs: s.crawler.timeoutMs, maxBytes: s.crawler.maxBytes, maxRedirects: 0 });
  let checks: { key: string; ok: boolean; detail: string }[];
  let html: string | null = null;
  try {
    const res = await fetcher(url);
    if (res.status === 200) html = res.body;
    const structured = await expectedStructured({ body: String(r.body ?? ""), custom_json_ld: (r.custom_json_ld as string | null) ?? null, members_only: r.members_only === true, preview_percent: (r.preview_percent as number | null) ?? null }, url);
    checks = verifyHtml(res.body, res.status, res.headers, { url, title: effectiveTitle({ title: String(r.title), description: "", seoTitle: (r.seo_title as string | null) ?? null, seoDescription: null }), structured });
    if (canonical !== url) {
      const found = /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']|<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i.exec(res.body);
      const canon = found?.[1] ?? found?.[2] ?? null;
      checks = checks.map((c) => (c.key === "canonical" ? { key: "canonical", ok: canon === canonical, detail: canon ? `canonical ${canon} (the post's canonical URL is ${canonical})` : "no canonical link" } : c));
    }
    checks.push(metadataCheck(res.body, (r.seo_description as string | null) ?? null));
  } catch (e) {
    checks = [{ key: "fetch", ok: false, detail: (e as Error).message.slice(0, 200) }];
  }
  // What the site does around the page: the revision, the follow-up, the sitemap, links and the promotion hand-off.
  const { afterPublishChecks } = await import("./after-publish-checks");
  checks.push(
    ...(await afterPublishChecks(db, {
      publicationId: id,
      postId: String(r.post_id),
      publishedVersion: (r.post_version as number | null) ?? null,
      path: `/${String(r.collection)}/${String(r.slug)}`,
      html,
      origin: origin.origin,
      now,
    })),
  );
  const ok = checks.every((c) => c.ok);
  const state: Verification["state"] = ok ? "passed" : opts.final ? "failed" : "retrying";
  const delay = VERIFY_DELAYS_MS[Math.min(opts.attempt, VERIFY_DELAYS_MS.length - 1)]!;
  const verification: Verification = { state, attempts: opts.attempt, checks, checkedAt: now.toISOString(), url, nextAt: state === "retrying" && r.executor === "web" ? new Date(now.getTime() + delay).toISOString() : null };
  await db.execute(sql`update seo_publications set verification = ${JSON.stringify(verification)}::jsonb, updated_at = now() where id = ${id}`);
  const failing = checks.filter((c) => !c.ok).map((c) => `${c.key}: ${c.detail}`);
  const calendarId = String(r.calendar_id);
  const by = opts.by ?? VERIFY_ACTOR;
  if (state !== "retrying" || opts.by) {
    await lifecycleNote(calendarId, "publication", { actor: by, reason: state === "passed" ? `Live check passed (${url}).` : `Live check ${state}: ${failing.join(" · ")}`.slice(0, 1000), detail: { publicationId: id, attempt: opts.attempt, checks: checks.map((c) => ({ key: c.key, ok: c.ok })) }, db });
  }
  if (state === "passed") {
    recordEditorialPublication("verified");
    await audit({ id: null, label: by }, "seo.calendar.publication_verified", calendarId, { publicationId: id, url, checks: checks.map((c) => c.key) }, { db });
    await notePublicationAudit(db, { calendarId, event: "verified", actor: { label: by }, publicationId: id, detail: { url, attempt: opts.attempt, checks: checks.map((c) => c.key) } });
  } else if (state === "failed") {
    recordEditorialPublication("verification_failed");
    await audit({ id: null, label: by }, "seo.calendar.publication_verification_failed", calendarId, { publicationId: id, url, checks }, { db });
    await notePublicationAudit(db, { calendarId, event: "verification_failed", actor: { label: by }, publicationId: id, detail: { url, attempt: opts.attempt, failing } });
    log.warn("calendar publication failed its live check", { operation: "editorial_publish", outcome: "verification_failed" });
    const { sendSeoAlert } = await import("../seo-intel/notify");
    await sendSeoAlert(
      `Editorial: the live check failed for ${url}`,
      `The calendar post was published, but its live page did not pass the check. It stays published; decide in the editor.\n\n${checks.map((c) => `${c.ok ? "✓" : "✗"} ${c.key}: ${c.detail}`).join("\n")}\n\nCheck it again or open it: ${origin.origin}/admin/calendar?status=published`,
    ).catch(() => false);
  }
  return verification;
}

/**
 * The editorial tick's part (jobs loop, so a slow page never holds a publication back): attempts whose lease ran out
 * are recovered, and the web app's live checks that are due run.
 */
export async function publicationSweep(now = new Date(), deps: VerifyDeps = {}): Promise<{ recovered: number; verified: number }> {
  const db = await getDb();
  let recovered = 0;
  // Pending past its lease: publish_flow never claimed it. The next attempt runs in the web app (runInline).
  const lost = rowsOf<{ id: string; calendar_id: string }>(
    await db.execute(sql`
      update seo_publications set status = 'failed', error_type = 'lost', error = 'publish_flow did not claim it in time; the next attempt runs in the web app.', lease_until = null, finished_at = now(), updated_at = now()
      where status = 'pending' and lease_until < ${now.toISOString()} returning id, calendar_id`),
  );
  for (const l of lost) {
    recordEditorialPublication("lost");
    await sync(l.calendar_id, AUTOMATION, "Publishing: the attempt was not picked up in time; the next one runs in the web app.", { publicationId: l.id }, db);
  }
  recovered += lost.length;
  // Claimed past its lease: the run stopped half-way. Nothing was published (the post and the attempt commit together).
  const stale = rowsOf<{ id: string; calendar_id: string; post_status: string | null }>(
    await db.execute(sql`select sp.id, sp.calendar_id, p.status as post_status from seo_publications sp left join post p on p.id = sp.post_id where sp.status = 'claimed' and sp.lease_until < ${now.toISOString()} limit 20`),
  );
  for (const st of stale) {
    if (st.post_status === "published") {
      await db.execute(sql`update seo_publications set status = 'cancelled', error_type = 'duplicate', error = 'The post was published another way meanwhile.', lease_until = null, finished_at = now(), updated_at = now() where id = ${st.id} and status = 'claimed'`);
      recordEditorialPublication("duplicate");
      await sync(st.calendar_id, AUTOMATION, "The post was published another way while an attempt held it.", { publicationId: st.id }, db);
    } else {
      await failPublication(st.id, new Error("The publishing run stopped before it finished (its lease ran out)."), now, db);
      recordEditorialPublication("lost");
    }
    recovered++;
  }
  // D-340: published, but the work that follows never finished (the run died after the commit, or it failed): finish it.
  const unfinished = rowsOf<Row>(
    await db.execute(sql`
      select * from seo_publications
      where status = 'published' and after_publish_at is null and after_publish_attempts < ${AFTER_PUBLISH_MAX_ATTEMPTS}
        and published_at < ${new Date(now.getTime() - AFTER_PUBLISH_GRACE_MS).toISOString()}
      order by published_at limit 10`),
  );
  for (const u of unfinished) {
    const pub = toPublication(u);
    if (await finishAfterPublishOf(db, pub)) {
      recovered++;
      await sync(pub.calendarId, AUTOMATION, "Published: the work that follows the publication was finished.", { publicationId: pub.id }, db);
    }
  }
  let verified = 0;
  const due = rowsOf<{ id: string; attempts: number }>(
    await db.execute(sql`
      select id, coalesce((verification->>'attempts')::int, 0) as attempts from seo_publications
      where status = 'published' and error_type is distinct from 'unpublished' and verification->>'state' in ('pending', 'retrying')
        and ((executor = 'web' and (verification->>'nextAt')::timestamptz <= ${now.toISOString()})
          or (executor = 'flow' and published_at < ${new Date(now.getTime() - FLOW_VERIFY_GRACE_MS).toISOString()}))
      order by published_at limit 5`),
  );
  for (const d of due) {
    const attempt = Number(d.attempts) + 1;
    try {
      await verifyPublication(d.id, { ...deps, now, attempt, final: attempt >= VERIFY_DELAYS_MS.length });
      verified++;
    } catch (err) {
      log.warn("publication live check failed to run", { operation: "editorial_publish", err });
    }
  }
  return { recovered, verified };
}

// --- Reading (the Pipeline view's panel, the API) -----------------------------------------------------------------

export type PublicationView = {
  lifecycle: LifecycleView;
  eligibility: Eligibility;
  publications: Publication[];
  events: LifecycleEvent[];
  requireApproval: boolean;
  /** D-192: the seven requirements for Publish now (the viewer's press is the approval), and a pending request. */
  checklist: Checklist;
  request: PublishRequest | null;
  actions: { approve: boolean; reject: boolean; validate: boolean; retry: boolean; cancel: boolean; verify: boolean; publish: boolean; withdraw: boolean; rollback: boolean };
  /** D-354: the versions a rollback may restore (newest first) and the version the post is at now. */
  rollback: { currentVersion: number | null; targets: { version: number; at: string; by: string }[] };
  /** D-354: the publishing status in the governance policy's words, and the newest immutable governance records. */
  governance: { status: GovernanceStatus; label: string; audit: AuditRecord[] };
  /** The fields' and states' names in words (the panel is a client component). */
  labels: { fields: typeof FIELD_LABELS; states: typeof LIFECYCLE_LABELS; audit: typeof AUDIT_EVENT_LABELS };
};

/** Everything the panel shows for one item: the five fields, what blocks publication, the attempts and the history. */
export async function publicationView(calendarId: string, viewer?: Actor | null): Promise<PublicationView | null> {
  const db = await getDb();
  const settings = await getEditorialSettings();
  const snap = await lifecycleSnapshot(calendarId, { db, requireApproval: settings.requireApproval });
  if (!snap) return null;
  const [lifecycle, publications, events] = await Promise.all([lifecycleOf(calendarId, db), publicationsFor(calendarId, 20, db), listLifecycleEvents(calendarId, 50, db)]);
  const mode: EligibilityMode = snap.snapshot.postStatus === "scheduled" ? "publish" : "schedule";
  const approver = canApprove(viewer) ? viewer : null;
  const [eligibility, now, request, audit, rollback] = await Promise.all([
    publicationEligibility(calendarId, { mode, db, settings }),
    publicationEligibility(calendarId, { mode: "publish_now", db, settings, approver }),
    publishRequestOf(calendarId, db),
    publicationAuditOf(calendarId, { limit: 20, db }),
    rollbackTargets(calendarId, db),
  ]);
  const d = snap.derived;
  const status = governanceStatus({ draft: d.draft, publication: d.publication, postStatus: snap.snapshot.postStatus, rejected: snap.snapshot.rejected, cancelled: snap.snapshot.publicationCancelled });
  const open = d.publication !== "published" && d.publication !== "publishing" && d.publication !== "cancelled";
  return {
    lifecycle: lifecycle!,
    eligibility,
    publications,
    events,
    requireApproval: settings.requireApproval,
    checklist: readinessChecklist(now, "publish_now"),
    request,
    actions: {
      approve: open && (d.draft === "ready_for_review" || (d.draft === "approved" && !snap.snapshot.approvalCurrent)),
      reject: open && snap.snapshot.postStatus !== null && d.draft !== "rejected" && d.draft !== "cancelled",
      validate: d.validation !== "valid" && d.topic !== "completed" && d.topic !== "cancelled",
      retry: d.publication === "failed" || publications[0]?.status === "failed",
      cancel: open && d.publication !== "not_scheduled",
      verify: publications.some((p) => p.status === "published"),
      publish: Boolean(approver) && d.publication !== "published" && d.publication !== "publishing" && snap.snapshot.postStatus !== null && !request,
      withdraw: Boolean(approver) && request !== null,
      rollback: Boolean(approver) && rollback.targets.length > 0,
    },
    rollback: { currentVersion: rollback.currentVersion, targets: rollback.targets.map(({ version, at, by }) => ({ version, at, by })) },
    governance: { status, label: GOVERNANCE_LABELS[status], audit },
    labels: { fields: FIELD_LABELS, states: LIFECYCLE_LABELS, audit: AUDIT_EVENT_LABELS },
  };
}
