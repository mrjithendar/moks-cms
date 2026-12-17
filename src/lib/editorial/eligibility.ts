import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { blockingFlag } from "./draft-flags";
import { rowsOf } from "@/db/rows";
import { publishIssues, type Actor } from "../posts";
import { OUTLINE_MARKER } from "../seo-intel/calendar";
import { lifecycleSnapshot, type GateStatus, type Lifecycle, type ValidationState } from "./lifecycle";
import { getEditorialSettings, type EditorialSettings } from "./settings";
import { GIT_SELF_APPROVED_SQL } from "./governance";
import { CLAIM_PILOT_HOLD_MESSAGE } from "./claim-pilot";

/**
 * Publication eligibility (D-181). A calendar post is published only when every requirement holds:
 *
 *   1. the topic is validated (validation "valid": its validation, or a person's override with a reason);
 *   2. the article exists and is complete (a written post, no generated outline, no draft still being written);
 *   3. the mandatory quality checks pass (the pipeline's content checks: the publishing checks, no fact-check error, a
 *      cover; and the quality gate when it is switched on), and no draft of it is in the claim verification pilot
 *      (KAN-238, "claim_pilot": a wait until a person ends its pilot);
 *   4. the required visual audits pass (when the visual audit gate is switched on);
 *   5. a person's editorial approval of the post as it is now exists (setting "Require a person's approval to
 *      publish", on by default); an edit after the approval asks for a new one. Not for an article pushed from Git
 *      with publish rights (D-223, D-354): the author's push is the approval. An article built on a Lab cloud
 *      experiment always needs it, whatever the setting (Phase 38, D-434), and its evidence must still hold
 *      (requirement 3, "lab_evidence");
 *   6. the publication schedule is confirmed (the post is scheduled and its time has come);
 *   7. no publication of it exists or is in progress.
 *
 * Every reason says which requirement failed and what kind it is:
 *   wait    the post stays scheduled and is checked again on the next tick (no approval yet, not validated yet,
 *           images still running, paused, waiting after a failed attempt, not due yet);
 *   hold    the content does not pass: the post goes back to draft with the reasons (as D-148's check before
 *           publishing did);
 *   refuse  it must not be published at all (already published, cancelled, another attempt holds it).
 *
 * The same function decides scheduling (mode "schedule": everything except the schedule itself) and a person's
 * publish now (mode "publish_now": the person's act is the approval). No code path publishes a calendar post without
 * passing it: the publish tick, publish_flow's claim and publish steps, a person's Schedule and the review queue's
 * Approve & publish all call it. AI has no override.
 */
export type ReasonCode =
  | "not_found"
  | "cancelled"
  | "already_published"
  | "publication_in_progress"
  | "topic_not_validated"
  | "no_post"
  | "article_incomplete"
  | "images_pending"
  | "quality_failed"
  | "quality_pending"
  | "visual_audit_failed"
  | "visual_audit_pending"
  | "approval_missing"
  | "approval_stale"
  | "lab_evidence"
  | "claim_pilot"
  | "not_scheduled"
  | "not_due"
  | "paused"
  | "backoff";
export type Reason = {
  code: ReasonCode;
  requirement: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  kind: "wait" | "hold" | "refuse";
  message: string;
  /** images_pending: how many image jobs are still running. */
  count?: number;
  /** A content check the save that publishes can fix itself (the outline, the cover, the post's publishing checks). */
  editable?: boolean;
};
export type EligibilityMode = "publish" | "schedule" | "publish_now";
export type Eligibility = {
  eligible: boolean;
  reasons: Reason[];
  /** The worst kind among the reasons: refuse > hold > wait; null when eligible. */
  verdict: "wait" | "hold" | "refuse" | null;
  lifecycle: Lifecycle | null;
  postId: string | null;
  checkedAt: string;
};

/** Who records automatic changes; never a person (its approval counts for nothing). Same as pipeline.ts AUTOMATION. */
export const AUTOMATION_LABEL = "editorial-automation";

/**
 * Whether an actor can give an editorial approval: an admin signed in as themselves (lib/admin.ts actorOf labels a
 * person by their email). Never the automation, a flow, the scheduler or an API key (label "api:<prefix>", which an
 * AI client may hold): those publish only what a person approved.
 */
export function canApprove(actor: Pick<Actor, "id" | "role" | "label"> | null | undefined): actor is Actor {
  return Boolean(actor && actor.id && actor.role === "admin" && actor.label !== AUTOMATION_LABEL && /^[^\s@:]+@[^\s@]+$/.test(actor.label));
}

/**
 * The quality and visual-audit gates (D-180, lib/editorial/quality/gate.ts qualityGate / visualAuditGate). A gate that
 * is switched on (`required`, Editorial → Editorial Settings → Writing → Quality Controls → Quality review) must have passed on the post as it is now
 * (a run of an earlier version is stale: wait for the new one). The image checks are requirement 4 (visual audit); the
 * other checks are requirement 3, so one failure is never reported twice. Tests replace these readers.
 */
export type GateFailureInfo = { checkId: string; label: string; status: string; explanation: string };
export type GateReading = GateStatus & { failures?: GateFailureInfo[]; critical?: GateFailureInfo[] };
export type GateReader = (target: { calendarId: string; postId: string | null }, db: Db) => Promise<GateReading | null>;
export type LabReader = (calendarId: string, db: Db) => Promise<{ linked: boolean; problems: string[] }>;
export const gates: { quality: GateReader; visual: GateReader; critical: (target: { calendarId: string; postId: string | null }, db: Db) => Promise<GateFailureInfo[]>; lab: LabReader; claimPilot: (calendarId: string, db: Db) => Promise<boolean> } = {
  quality: async (target, db) => (await import("./quality/gate")).qualityGate(target, db),
  visual: async (target, db) => (await import("./quality/gate")).visualAuditGate(target, db),
  // Phase 11 (D-355): the rules' critical blockers of the post as it is now (from its current check run, else run in
  // memory: no model, nothing written).
  critical: async (target, db) => (target.postId ? (await import("./quality/gate")).approvalBlockers({ calendarId: target.calendarId, postId: target.postId }, db) : []),
  // Phase 38 (D-434): an article built on a Lab experiment is held while its evidence is stale, blocked or simulated.
  lab: async (calendarId, db) => (await import("../lab-experiments/article/evidence")).labArticleHold(calendarId, { db }),
  // KAN-238: a draft of the item is in the claim verification pilot (lib/editorial/claim-pilot.ts).
  claimPilot: async (calendarId, db) => (await import("./claim-pilot")).claimPilotHold(calendarId, db),
};

const failureWords = (failures: GateFailureInfo[]) =>
  failures
    .slice(0, 5)
    .map((f) => `${f.label} (${f.status})`)
    .join(", ");

/** What a save is about to store (a person publishing or scheduling with edits): checked instead of the stored post. */
export type PendingContent = { body: string; hasCover: boolean };

/**
 * The content checks the pipeline runs before validating an item (pipeline.ts validate) and again before publishing.
 * With `pending` (a save that publishes or schedules), the outline and the cover are checked on what the save stores
 * and the publishing checks are left to that save, which runs them on the same values (posts.ts validate).
 */
export async function contentIssues(db: Db, postId: string, calendarId: string | null, now = new Date(), pending?: PendingContent): Promise<string[]> {
  const [p] = rowsOf<{ outline: boolean; featured: boolean; agent_errors: number; generating: boolean }>(
    await db.execute(sql`
      select (ltrim(p.body) like ${`${OUTLINE_MARKER}%`}) as outline, (p.featured_image is not null) as featured,
        coalesce((select count(*)::int from seo_drafts d, jsonb_array_elements(d.flags) f
          where d.id = (select id from seo_drafts where calendar_id = ${calendarId} and kind in ('new_article', 'git_import') order by created_at desc limit 1)
            and ${blockingFlag}), 0) as agent_errors,
        exists (select 1 from seo_drafts d where d.calendar_id = ${calendarId} and d.status = 'generating') as generating
      from post p where p.id = ${postId} and p.deleted_at is null`),
  );
  if (!p) return ["The post does not exist or is in the trash."];
  const issues: string[] = [];
  const outline = pending ? pending.body.trimStart().startsWith(OUTLINE_MARKER) : p.outline;
  const featured = pending ? pending.hasCover : p.featured;
  if (p.generating) issues.push("The draft is still being written.");
  if (outline) issues.push("The draft is still the generated outline.");
  if (p.agent_errors > 0) issues.push(`The draft has ${p.agent_errors} fact-check error(s).`);
  if (!featured) issues.push("The post has no cover image.");
  if (!pending) issues.push(...(await publishIssues(postId, now)));
  return issues;
}

type ItemRow = {
  id: string;
  status: string;
  pipeline_state: string;
  post_id: string | null;
  post_status: string | null;
  published_at: string | null;
  schedule_origin: string | null;
  next_publish_at: string | null;
  approved_at: string | null;
  approved_by_label: string | null;
  /** The item's brief source. */
  source?: string | null;
  /** An article pushed from Git by someone with publish rights: needs no approval (D-223, D-354 G-SEC-1). */
  git_self_approved?: boolean;
  publication_cancelled_at: string | null;
  active_images: number;
  active_cover: number;
  other_publication: string | null;
  published_elsewhere: number;
};

const VALIDATION_WORDS: Record<ValidationState, string> = {
  new: "The topic is not validated yet: validate it (Topics) or mark it validated with a reason.",
  processing: "The topic is being validated.",
  valid: "",
  invalid: "The topic's validation found it should not be a new article. A person can mark it validated with a reason.",
  held: "The topic's validation is held for a person: decide in Topics, or mark it validated with a reason.",
  failed: "The topic's validation failed: run it again, or mark it validated with a reason.",
};

const rank = { wait: 1, hold: 2, refuse: 3 } as const;

export async function publicationEligibility(
  calendarId: string,
  opts: { mode: EligibilityMode; now?: Date; db?: Db; settings?: EditorialSettings; approver?: Actor | null; publicationId?: string | null; pending?: PendingContent } = { mode: "publish" },
): Promise<Eligibility> {
  const db = opts.db ?? (await getDb());
  const now = opts.now ?? new Date();
  const settings = opts.settings ?? (await getEditorialSettings());
  const reasons: Reason[] = [];
  const done = (lifecycle: Lifecycle | null, postId: string | null): Eligibility => {
    const verdict = reasons.reduce<Eligibility["verdict"]>((w, r) => (w === null || rank[r.kind] > rank[w] ? r.kind : w), null);
    return { eligible: reasons.length === 0, reasons, verdict, lifecycle, postId, checkedAt: now.toISOString() };
  };
  const [item] = rowsOf<ItemRow>(
    await db.execute(sql`
      select c.id, c.status, c.pipeline_state, c.post_id, p.status as post_status, p.published_at, c.schedule_origin, c.next_publish_at,
        c.approved_at, c.approved_by_label, c.publication_cancelled_at, c.brief ->> 'source' as source, coalesce(${sql.raw(GIT_SELF_APPROVED_SQL)}, false) as git_self_approved,
        (select count(*)::int from media_generation_job j where j.post_id = c.post_id and j.status in ('pending', 'queued', 'running', 'reviewing')) as active_images,
        (select count(*)::int from media_generation_job j where j.post_id = c.post_id and j.purpose = 'featured' and j.status in ('pending', 'queued', 'running', 'reviewing')) as active_cover,
        (select sp.id::text from seo_publications sp where sp.calendar_id = c.id and sp.status in ('pending', 'claimed')
          and (${opts.publicationId ?? null}::uuid is null or sp.id <> ${opts.publicationId ?? null}::uuid) limit 1) as other_publication,
        (select count(*)::int from seo_publications sp where sp.post_id = c.post_id and sp.status = 'published' and sp.error_type is distinct from 'unpublished') as published_elsewhere
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${calendarId}`),
  );
  if (!item) {
    reasons.push({ code: "not_found", requirement: 2, kind: "refuse", message: "The calendar item does not exist." });
    return done(null, null);
  }
  const lab = await gates.lab(calendarId, db);
  const requireApproval = settings.requireApproval || lab.linked;
  const snap = await lifecycleSnapshot(calendarId, { db, requireApproval });
  const lifecycle = snap?.derived ?? null;

  // 7. No publication exists or is in progress.
  if (item.status === "published" || item.post_status === "published" || item.pipeline_state === "published" || item.published_elsewhere > 0) {
    reasons.push({ code: "already_published", requirement: 7, kind: "refuse", message: "This article is already published." });
    return done(lifecycle, item.post_id);
  }
  if (item.status === "dropped" || item.pipeline_state === "cancelled") {
    reasons.push({ code: "cancelled", requirement: 7, kind: "refuse", message: "This calendar item is cancelled." });
    return done(lifecycle, item.post_id);
  }
  if (item.publication_cancelled_at && opts.mode === "publish") {
    reasons.push({ code: "cancelled", requirement: 7, kind: "refuse", message: "A person cancelled this publication. Approve or schedule it again to publish it." });
  }
  if (item.other_publication) reasons.push({ code: "publication_in_progress", requirement: 7, kind: opts.mode === "publish" ? "wait" : "refuse", message: "Another publication attempt for this item is in progress." });

  // 1. The topic is validated.
  const validation = lifecycle?.validation ?? "new";
  if (validation !== "valid") reasons.push({ code: "topic_not_validated", requirement: 1, kind: "wait", message: VALIDATION_WORDS[validation] });

  // 2 and 3. The article exists, is complete and passes the content checks.
  if (!item.post_id) {
    reasons.push({ code: "no_post", requirement: 2, kind: "wait", message: "The article has no draft post yet." });
    return done(lifecycle, null);
  }
  if (item.active_images > 0) reasons.push({ code: "images_pending", requirement: 2, kind: "wait", count: item.active_images, message: `Waiting for ${item.active_images} image job${item.active_images === 1 ? "" : "s"}.` });
  const issues = await contentIssues(db, item.post_id, calendarId, now, opts.pending);
  const writing = issues.some((i) => /still being written/.test(i));
  for (const issue of issues) {
    // D-192: what clears on its own is not a fault of the content: while the draft is being written its outline is
    // expected, and while the cover job runs the missing cover is (images_pending says so).
    if (writing && /generated outline/.test(issue)) continue;
    if (item.active_cover > 0 && /no cover image/.test(issue)) continue;
    const incomplete = /still being written|generated outline|does not exist/.test(issue);
    const editable = !/still being written|does not exist|fact-check error/.test(issue);
    reasons.push({ code: incomplete ? "article_incomplete" : "quality_failed", requirement: incomplete ? 2 : 3, kind: /still being written/.test(issue) ? "wait" : "hold", message: issue, ...(editable ? { editable: true } : {}) });
  }
  const target = { calendarId, postId: item.post_id };
  const [quality, visual] = await Promise.all([gates.quality(target, db), gates.visual(target, db)]);
  const imageChecks = new Set((visual?.failures ?? []).map((f) => f.checkId));
  if (quality?.required && !quality.passed) {
    const pending = quality.status === "running" || quality.status === "not_run" || quality.status === "stale";
    const others = (quality.failures ?? []).filter((f) => !imageChecks.has(f.checkId));
    if (pending) reasons.push({ code: "quality_pending", requirement: 3, kind: "wait", message: quality.status === "stale" ? "The post changed since its quality checks ran: they run again on this version." : "The quality checks have not passed on the current version yet." });
    else if (others.length || !imageChecks.size) reasons.push({ code: "quality_failed", requirement: 3, kind: "hold", message: others.length ? `The quality checks failed: ${failureWords(others)}.` : "The quality checks failed." });
  } else if (!quality?.required) {
    // Phase 11 (D-355): with the gate off, the rules' critical blockers still hold an item (a claim without evidence in a
    // crew draft, an invented citation, failed Lab output…), for a person's publish and the automation alike.
    const critical = quality?.critical?.length ? quality.critical : await gates.critical(target, db);
    if (critical.length) reasons.push({ code: "quality_failed", requirement: 3, kind: "hold", message: `Critical quality failures: ${failureWords(critical)}.` });
  }

  // Phase 38 (D-434): the measured figures of a Lab-backed article must still be the experiment's current evidence.
  for (const message of lab.problems) reasons.push({ code: "lab_evidence", requirement: 3, kind: "hold", message });

  // KAN-238: a draft in the claim verification pilot is not published until a person ends its pilot. A wait, not a
  // hold: the post keeps its schedule and approval, and goes out on the next tick after End pilot if all else holds.
  if (await gates.claimPilot(calendarId, db)) reasons.push({ code: "claim_pilot", requirement: 3, kind: "wait", message: CLAIM_PILOT_HOLD_MESSAGE });

  // 4. The required visual audits pass.
  if (visual?.required && !visual.passed) {
    const pending = visual.status === "running" || visual.status === "not_run" || visual.status === "stale";
    // While the whole run is pending, requirement 3 already says so.
    if (!pending) reasons.push({ code: "visual_audit_failed", requirement: 4, kind: "hold", message: visual.failures?.length ? `The visual audit failed: ${failureWords(visual.failures)}.` : "The visual audit failed." });
    else if (!(quality?.required && !quality.passed)) reasons.push({ code: "visual_audit_pending", requirement: 4, kind: "wait", message: "The visual audit has not passed on the current images yet." });
  }

  // 5. A person's editorial approval of the post as it is now.
  // D-223: an article pushed from Git needs none when its author pushed it with publish rights (D-354, G-SEC-1: a
  // posts:draft key's push waits for an approval like any other draft).
  // Phase 38 (D-434): a Lab-backed article always waits for a person, even with the setting off.
  if (requireApproval && !item.git_self_approved && !(opts.mode !== "publish" && canApprove(opts.approver))) {
    if (!snap?.snapshot.approvalCurrent) {
      reasons.push(
        item.approved_at
          ? { code: "approval_stale", requirement: 5, kind: "wait", message: `The post changed after ${item.approved_by_label ?? "a person"} approved it: approve it again.` }
          : { code: "approval_missing", requirement: 5, kind: "wait", message: "Waiting for a person's approval." },
      );
    }
  }

  // 6. The publication schedule is confirmed and due.
  if (opts.mode === "publish") {
    if (item.post_status !== "scheduled" || !item.published_at) reasons.push({ code: "not_scheduled", requirement: 6, kind: "refuse", message: "The post is not scheduled for publication." });
    else if (Date.parse(item.published_at) > now.getTime()) reasons.push({ code: "not_due", requirement: 6, kind: "wait", message: "Its publication time has not come yet." });
    if (item.schedule_origin === "automation" && settings.paused) reasons.push({ code: "paused", requirement: 6, kind: "wait", message: `Due, but automatic publishing is paused${settings.pauseReason ? `: ${settings.pauseReason}` : ""}. It goes out after Resume.` });
    if (item.next_publish_at && Date.parse(item.next_publish_at) > now.getTime()) reasons.push({ code: "backoff", requirement: 6, kind: "wait", message: "Waiting before the next attempt after a failed one." });
  }
  return done(lifecycle, item.post_id);
}

/** The reasons as one line for a note (calendar, history, audit). */
export function reasonsLine(reasons: Reason[], max = 1000): string {
  return reasons.map((r) => r.message).join(" · ").slice(0, max);
}

/**
 * D-192: the waits that clear on their own, without anyone doing anything: image jobs still running, quality checks or
 * the visual audit still to run on this version, the draft still being written, the publication time still to come.
 * A person's Publish / Schedule held up only by these is not a failure: their request is recorded and the publish
 * tick carries it out once the waits clear (publication.ts publishRequestsTick). Every other wait needs someone
 * (a topic to validate, an approval, a paused policy) and is reported like a hold.
 */
export const SELF_CLEARING: ReadonlySet<ReasonCode> = new Set<ReasonCode>(["images_pending", "quality_pending", "visual_audit_pending", "article_incomplete", "not_due"]);

/** Whether every reason is a wait that clears on its own (and there is at least one). */
export function onlySelfClearing(reasons: readonly Reason[]): boolean {
  return reasons.length > 0 && reasons.every((r) => r.kind === "wait" && SELF_CLEARING.has(r.code));
}

/** What a queued request waits for, in words: "the 1 image finishes", "the quality checks pass", … */
export function waitingFor(reasons: readonly Reason[]): string {
  const parts: string[] = [];
  for (const r of reasons) {
    const part =
      r.code === "images_pending"
        ? r.count === 1
          ? "the 1 image finishes"
          : r.count
            ? `the ${r.count} images finish`
            : "the images finish"
        : r.code === "quality_pending"
          ? "the quality checks pass"
          : r.code === "visual_audit_pending"
            ? "the visual audit passes"
            : r.code === "article_incomplete"
              ? "the draft is written"
              : r.code === "not_due"
                ? "its publication time comes"
                : r.message.replace(/\.$/, "").toLowerCase();
    if (!parts.includes(part)) parts.push(part);
  }
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
}

/** The words a person sees for a queued Publish / Schedule. */
export function queuedMessage(mode: EligibilityMode, reasons: readonly Reason[]): string {
  return `${mode === "schedule" ? "Will be scheduled" : "Will publish"} when ${waitingFor(reasons)}.`;
}

/** D-192 readiness checklist: the seven requirements, each ok / waiting / blocked, with the reasons in words. */
export const REQUIREMENT_LABELS: Record<Reason["requirement"], string> = {
  1: "Topic validated",
  2: "Article complete",
  3: "Quality checks",
  4: "Visual audit",
  5: "Person's approval",
  6: "Publication schedule",
  7: "No other publication",
};
export type ChecklistState = "ok" | "waiting" | "blocked";
export type ChecklistRow = { requirement: Reason["requirement"]; label: string; state: ChecklistState; reasons: string[] };
export type Checklist = {
  mode: EligibilityMode;
  rows: ChecklistRow[];
  /** A hold or refuse reason exists: the button that would publish or schedule is disabled, with `hint` saying why. */
  blocked: boolean;
  hint: string | null;
  /** Only waits that clear on their own: pressing the button records the request (D-192). */
  queues: boolean;
  /** In the post editor the save can fix the content checks itself: blocked only by what a save cannot change. */
  blockedForEditor: boolean;
};

export function readinessChecklist(elig: Pick<Eligibility, "reasons">, mode: EligibilityMode): Checklist {
  const rows = ([1, 2, 3, 4, 5, 6, 7] as const).map((n): ChecklistRow => {
    const mine = elig.reasons.filter((r) => r.requirement === n);
    const state: ChecklistState = !mine.length ? "ok" : mine.some((r) => r.kind !== "wait") ? "blocked" : "waiting";
    return { requirement: n, label: REQUIREMENT_LABELS[n], state, reasons: mine.map((r) => r.message) };
  });
  const blocking = elig.reasons.filter((r) => r.kind !== "wait");
  const notEditable = blocking.filter((r) => !r.editable);
  return {
    mode,
    rows,
    blocked: blocking.length > 0,
    hint: blocking.length ? reasonsLine(blocking, 500) : null,
    queues: onlySelfClearing(elig.reasons),
    blockedForEditor: notEditable.length > 0,
  };
}
