import { sql, type SQL } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { recordLifecycleOutOfOrder } from "../metrics";
import { getEditorialSettings } from "./settings";

/**
 * The editorial lifecycle (D-181): five independent fields on every calendar item, each with its own states, allowed
 * transitions and history (seo_lifecycle_events).
 *
 *   topic        the topic itself; "scheduled" means it has a calendar date (topic calendar scheduling)
 *   validation   the topic's validation (seo_topic_candidates.validation) or a person's override with a reason
 *   draft        the article: research, writing, assets, checks, review
 *   asset        the article's images (and their visual audit once the visual auditor's gate is on)
 *   publication  the post's publication: planned, approval, the publication schedule, publish_flow's attempts
 *
 * Calendar scheduling (topic "scheduled": a date on the calendar) and publication scheduling (publication
 * "scheduled": the post is set to go live at a time) are separate fields and never imply each other.
 *
 * The fields follow what happened: the pipeline (pipeline_state, lib/editorial/pipeline.ts), the post, the topic's
 * validation, people's approvals, rejections and cancellations, and the publication attempts (seo_publications).
 * deriveLifecycle() computes all five from one snapshot; syncLifecycle() stores what changed with who did it and why.
 * A change the transition table does not allow is stored anyway (it happened) with detail.outOfOrder, a warning and a
 * metric: a post published outside publish_flow, for instance, shows up there. Person actions (publication.ts) check
 * the table first and refuse a transition it does not allow.
 */
export const LIFECYCLE_FIELDS = ["topic", "validation", "draft", "asset", "publication"] as const;
export type LifecycleField = (typeof LIFECYCLE_FIELDS)[number];

export const TOPIC_STATES = ["new", "validated", "scheduled", "in_progress", "completed", "cancelled"] as const;
export const VALIDATION_STATES = ["new", "processing", "valid", "invalid", "held", "failed"] as const;
export const DRAFT_STATES = ["not_started", "researching", "drafting", "generating_assets", "validating", "needs_attention", "ready_for_review", "approved", "rejected", "cancelled"] as const;
export const ASSET_STATES = ["pending", "generating", "generated", "auditing", "verified", "needs_attention", "failed"] as const;
export const PUBLICATION_STATES = ["not_scheduled", "planned", "awaiting_approval", "approved", "scheduled", "publishing", "published", "failed", "cancelled"] as const;

export type TopicState = (typeof TOPIC_STATES)[number];
export type ValidationState = (typeof VALIDATION_STATES)[number];
export type DraftState = (typeof DRAFT_STATES)[number];
export type AssetState = (typeof ASSET_STATES)[number];
export type PublicationState = (typeof PUBLICATION_STATES)[number];
export type Lifecycle = { topic: TopicState; validation: ValidationState; draft: DraftState; asset: AssetState; publication: PublicationState };
type StateOf<F extends LifecycleField> = Lifecycle[F];

export const STATES: { [F in LifecycleField]: readonly StateOf<F>[] } = { topic: TOPIC_STATES, validation: VALIDATION_STATES, draft: DRAFT_STATES, asset: ASSET_STATES, publication: PUBLICATION_STATES };
/** The column of each field (a constant map: the only names ever put into SQL from here). */
export const COLUMN: Record<LifecycleField, string> = { topic: "topic_state", validation: "validation_state", draft: "draft_state", asset: "asset_state", publication: "publication_state" };

export const FIELD_LABELS: Record<LifecycleField, string> = { topic: "Topic", validation: "Validation", draft: "Draft", asset: "Images", publication: "Publication" };
export const LIFECYCLE_LABELS: { [F in LifecycleField]: Record<StateOf<F>, string> } = {
  topic: { new: "New", validated: "Validated", scheduled: "On the calendar", in_progress: "In progress", completed: "Completed", cancelled: "Cancelled" },
  validation: { new: "Not validated", processing: "Validating", valid: "Valid", invalid: "Invalid", held: "Held for a person", failed: "Validation failed" },
  draft: { not_started: "Not started", researching: "Researching", drafting: "Writing", generating_assets: "Making images", validating: "Checking", needs_attention: "Needs attention", ready_for_review: "Ready for review", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" },
  asset: { pending: "Not started", generating: "Generating", generated: "Generated", auditing: "Being audited", verified: "Verified", needs_attention: "Needs attention", failed: "Failed" },
  publication: { not_scheduled: "Not scheduled", planned: "Planned", awaiting_approval: "Awaiting approval", approved: "Approved", scheduled: "Scheduled", publishing: "Publishing", published: "Published", failed: "Failed", cancelled: "Cancelled" },
};

/**
 * The allowed transitions. Retries and corrections go back (a failed draft is written again, an edited post needs a
 * new approval). The ends are final except for one person action: unpublishing the article in the post editor takes a
 * completed topic back to in progress and a published publication to cancelled (D-295).
 */
export const TRANSITIONS: { [F in LifecycleField]: Record<StateOf<F>, readonly StateOf<F>[]> } = {
  topic: {
    new: ["validated", "scheduled", "in_progress", "completed", "cancelled"],
    validated: ["new", "scheduled", "in_progress", "completed", "cancelled"],
    scheduled: ["new", "validated", "in_progress", "completed", "cancelled"],
    in_progress: ["new", "validated", "scheduled", "completed", "cancelled"],
    completed: ["in_progress"], // D-295: the article was unpublished in the post editor
    cancelled: ["new", "validated", "scheduled", "in_progress"],
  },
  validation: {
    new: ["processing", "valid", "invalid", "held", "failed"],
    processing: ["new", "valid", "invalid", "held", "failed"],
    valid: ["processing", "invalid", "held"],
    invalid: ["processing", "valid", "held"],
    held: ["processing", "valid", "invalid"],
    failed: ["new", "processing", "valid", "invalid", "held"],
  },
  draft: {
    not_started: ["researching", "drafting", "generating_assets", "needs_attention", "cancelled"],
    researching: ["not_started", "drafting", "generating_assets", "needs_attention", "cancelled"],
    drafting: ["not_started", "researching", "generating_assets", "validating", "needs_attention", "ready_for_review", "cancelled"],
    generating_assets: ["drafting", "validating", "needs_attention", "ready_for_review", "approved", "cancelled"],
    validating: ["drafting", "generating_assets", "needs_attention", "ready_for_review", "approved", "cancelled"],
    needs_attention: ["not_started", "researching", "drafting", "generating_assets", "validating", "ready_for_review", "approved", "rejected", "cancelled"],
    ready_for_review: ["drafting", "generating_assets", "validating", "needs_attention", "approved", "rejected", "cancelled"],
    approved: ["drafting", "generating_assets", "validating", "needs_attention", "ready_for_review", "rejected", "cancelled"],
    rejected: ["not_started", "researching", "drafting", "generating_assets", "validating", "needs_attention", "ready_for_review", "approved", "cancelled"],
    cancelled: ["not_started", "researching", "drafting", "generating_assets", "validating", "needs_attention", "ready_for_review"],
  },
  asset: {
    pending: ["generating", "generated", "failed"],
    generating: ["pending", "generated", "failed"],
    generated: ["pending", "generating", "auditing", "verified", "needs_attention", "failed"],
    auditing: ["generating", "generated", "verified", "needs_attention", "failed"],
    verified: ["pending", "generating", "generated", "auditing", "needs_attention"],
    needs_attention: ["generating", "generated", "auditing", "verified", "failed"],
    failed: ["pending", "generating", "generated"],
  },
  publication: {
    not_scheduled: ["planned", "awaiting_approval", "approved", "scheduled", "cancelled"],
    planned: ["not_scheduled", "awaiting_approval", "approved", "scheduled", "cancelled"],
    awaiting_approval: ["not_scheduled", "planned", "approved", "scheduled", "cancelled"],
    approved: ["not_scheduled", "planned", "awaiting_approval", "scheduled", "cancelled"],
    scheduled: ["not_scheduled", "planned", "awaiting_approval", "approved", "publishing", "failed", "cancelled"],
    publishing: ["scheduled", "awaiting_approval", "published", "failed"],
    published: ["cancelled"], // D-295: unpublished in the post editor
    failed: ["not_scheduled", "planned", "awaiting_approval", "approved", "scheduled", "publishing", "cancelled"],
    cancelled: ["not_scheduled", "planned", "awaiting_approval", "approved", "scheduled"],
  },
};

export function canTransition<F extends LifecycleField>(field: F, from: StateOf<F>, to: StateOf<F>): boolean {
  return from === to || (TRANSITIONS[field][from] as readonly string[]).includes(to);
}

/** A person's action the transition table does not allow (409 with the states in words). */
export class LifecycleError extends Error {
  readonly status = 409;
  readonly code = "lifecycle";
  constructor(message: string) {
    super(message);
  }
}

export function assertTransition<F extends LifecycleField>(field: F, from: StateOf<F>, to: StateOf<F>, what: string): void {
  if (canTransition(field, from, to)) return;
  const labels = LIFECYCLE_LABELS[field] as Record<string, string>;
  throw new LifecycleError(`${what}: the ${FIELD_LABELS[field].toLowerCase()} is ${labels[from] ?? from}, and it cannot become ${labels[to] ?? to} from there.`);
}

// --- Deriving the five fields -----------------------------------------------------------------------------------

/** What a visual-audit gate reports (Phase 7's lib/editorial/quality/gate.ts shape; null until that gate exists). */
export type GateStatus = { required: boolean; passed: boolean; status: "passed" | "blocked" | "running" | "not_run" | "stale" };

export type LifecycleSnapshot = {
  /** seo_editorial_calendar.status (legacy: suggested, planned, drafting, published, dropped…). */
  calendarStatus: string;
  pipelineState: string;
  targetDate: string | null;
  postStatus: string | null;
  cover: boolean;
  /** The topic's validation from its candidate (CANDIDATE_VALIDATION_SQL), null when it has none. */
  candidateValidation: ValidationState | null;
  validationOverride: boolean;
  /** A person approved the post exactly as it is now. */
  approvalCurrent: boolean;
  requireApproval: boolean;
  /** A person rejected the draft and it has not been edited since. */
  rejected: boolean;
  publicationCancelled: boolean;
  /** The newest publication attempt's status (seo_publications), null when none. */
  latestPublication: string | null;
  researching?: boolean;
  visualGate?: GateStatus | null;
};

/** Pipeline states after which the draft is written, has its images and passed the content checks. */
/** ready_for_review: written, images done, every mandatory quality check passed, waiting for a person (D-180). */
const READY_STATES = new Set(["ready_for_review", "content_validated", "scheduled", "publish_failed"]);
const NOT_STARTED = new Set(["topic_selected", "calendar_created"]);
const NEEDS_ATTENTION = new Set(["research_failed", "generation_failed", "image_generation_failed", "validation_failed"]);

const isPublished = (s: LifecycleSnapshot) => s.calendarStatus === "published" || s.pipelineState === "published" || s.postStatus === "published";
const isCancelled = (s: LifecycleSnapshot) => s.calendarStatus === "dropped" || s.pipelineState === "cancelled";

export function deriveLifecycle(s: LifecycleSnapshot): Lifecycle {
  const validation: ValidationState = s.validationOverride ? "valid" : (s.candidateValidation ?? "new");
  return { topic: deriveTopic(s, validation), validation, draft: deriveDraft(s), asset: deriveAsset(s), publication: derivePublication(s) };
}

function deriveTopic(s: LifecycleSnapshot, validation: ValidationState): TopicState {
  if (isPublished(s)) return "completed";
  if (isCancelled(s)) return "cancelled";
  if (!NOT_STARTED.has(s.pipelineState)) return "in_progress";
  if (s.targetDate) return "scheduled";
  return validation === "valid" ? "validated" : "new";
}

function deriveDraft(s: LifecycleSnapshot): DraftState {
  if (isPublished(s)) return "approved";
  if (isCancelled(s)) return "cancelled";
  if (s.rejected) return "rejected";
  if (NOT_STARTED.has(s.pipelineState)) return "not_started";
  if (s.pipelineState === "article_research") return s.researching ? "researching" : "drafting";
  if (NEEDS_ATTENTION.has(s.pipelineState)) return "needs_attention";
  if (s.pipelineState === "article_drafted") return "generating_assets";
  if (s.pipelineState === "images_generated") return "validating";
  return s.approvalCurrent ? "approved" : "ready_for_review";
}

function deriveAsset(s: LifecycleSnapshot): AssetState {
  const p = s.pipelineState;
  if (NOT_STARTED.has(p) || p === "article_research" || p === "research_failed" || p === "generation_failed") return "pending";
  if (p === "article_drafted") return "generating";
  if (p === "image_generation_failed") return "failed";
  if (p === "cancelled") return s.cover ? "generated" : "pending";
  const g = s.visualGate;
  if (g) {
    if (g.status === "passed") return "verified";
    if (g.required && g.status === "running") return "auditing";
    if (g.required && g.status === "blocked") return "needs_attention";
  }
  return "generated";
}

function derivePublication(s: LifecycleSnapshot): PublicationState {
  if (isPublished(s)) return "published";
  if (isCancelled(s)) return "cancelled";
  if (s.latestPublication === "pending" || s.latestPublication === "claimed") return "publishing";
  if (s.publicationCancelled) return "cancelled";
  if (s.pipelineState === "publish_failed") return "failed";
  const awaiting = s.requireApproval && !s.approvalCurrent;
  if (s.postStatus === "scheduled") return awaiting ? "awaiting_approval" : "scheduled";
  if (READY_STATES.has(s.pipelineState)) {
    if (awaiting) return "awaiting_approval";
    if (s.approvalCurrent) return "approved";
  }
  return s.targetDate ? "planned" : "not_scheduled";
}

/**
 * The topic's validation from its candidate's verdict (seo_topic_candidates.validation_status, D-178: new, valid,
 * invalid, held, failed; a person's override in Topics sets valid), as SQL over a candidate row aliased `t`. A new
 * topic a validate_calendar_topic_flow run holds is being validated. The same rules as 0078_publication_lifecycle.sql's
 * backfill (tests compare the two).
 */
export const CANDIDATE_VALIDATION_SQL = `CASE
      WHEN t."validation_status" = 'new' AND t."validation_claimed_by" IS NOT NULL THEN 'processing'
      ELSE t."validation_status" END`;

/**
 * A person's approval of the post as it is now, as SQL over the calendar row `c` and its post `p`: an approval exists,
 * the approver is still an admin and not banned (a ban or a demotion takes their approvals back, D-340), and nothing
 * readers see changed since (editorial_content_hash).
 */
export const APPROVAL_CURRENT_SQL = `c.approved_by is not null and c.approved_content_hash is not null and p.id is not null
        and c.approved_content_hash = editorial_content_hash(p.id)
        and exists (select 1 from "user" au where au.id = c.approved_by and au.role = 'admin' and coalesce(au.banned, false) = false)`;

type SnapshotRow = {
  id: string;
  status: string;
  pipeline_state: string;
  target_date: string | null;
  post_status: string | null;
  cover: boolean | null;
  candidate_validation: string | null;
  validation_override: boolean;
  approval_current: boolean;
  rejected: boolean;
  publication_cancelled: boolean;
  latest_publication: string | null;
  visual_status: string | null;
  topic_state: string;
  validation_state: string;
  draft_state: string;
  asset_state: string;
  publication_state: string;
};

function snapshotQuery(where: SQL): SQL {
  return sql`
    select c.id, c.status, c.pipeline_state, c.target_date::text as target_date, c.topic_state, c.validation_state, c.draft_state, c.asset_state, c.publication_state,
      p.status as post_status, (p.featured_image is not null) as cover,
      (select ${sql.raw(CANDIDATE_VALIDATION_SQL)} from seo_topic_candidates t where t.calendar_id = c.id order by t.updated_at desc limit 1) as candidate_validation,
      (c.validation_override_at is not null) as validation_override,
      (${sql.raw(APPROVAL_CURRENT_SQL)}) as approval_current,
      (c.rejected_at is not null and (p.id is null or p.saved_at <= c.rejected_at)) as rejected,
      (c.publication_cancelled_at is not null) as publication_cancelled,
      (select sp.status from seo_publications sp where sp.calendar_id = c.id order by sp.created_at desc limit 1) as latest_publication,
      (select case when r.status = 'running' then 'running'
          when exists (select 1 from seo_quality_checks q where q.run_id = r.id and q.category = 'images' and q.mandatory and q.status in ('failed', 'unverified')) then 'blocked'
          else 'passed' end
        from seo_quality_runs r where r.calendar_id = c.id and r.post_id = c.post_id and r.status <> 'cancelled' order by r.started_at desc limit 1) as visual_status
    from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
    where ${where}`;
}

const VALID_VALIDATION = new Set<string>(VALIDATION_STATES);

/** The settings the derivation reads: the approval setting (D-181) and whether the quality gate is on (D-180). */
type Rules = { requireApproval: boolean; qualityRequired: boolean };

async function rulesOf(db: Db, requireApproval?: boolean): Promise<Rules> {
  const { getQualitySettings } = await import("./quality/settings");
  const [approval, quality] = await Promise.all([requireApproval ?? getEditorialSettings().then((x) => x.requireApproval), getQualitySettings(db)]);
  return { requireApproval: approval, qualityRequired: quality.enabled };
}

/**
 * The images' audit from the item's latest check run (D-180), for the asset field: running, blocked (a mandatory image
 * check failed or went unverified) or passed. An edit makes the run stale; the pipeline then starts a new one, which
 * shows here as running again.
 */
function visualGateOf(r: SnapshotRow, required: boolean): GateStatus | null {
  const st = r.visual_status;
  if (st !== "running" && st !== "blocked" && st !== "passed") return null;
  return { required, passed: st === "passed", status: st };
}

function toSnapshot(r: SnapshotRow, rules: Rules): LifecycleSnapshot {
  return {
    calendarStatus: r.status,
    pipelineState: r.pipeline_state,
    targetDate: r.target_date,
    postStatus: r.post_status,
    cover: Boolean(r.cover),
    candidateValidation: r.candidate_validation && VALID_VALIDATION.has(r.candidate_validation) ? (r.candidate_validation as ValidationState) : null,
    validationOverride: Boolean(r.validation_override),
    approvalCurrent: Boolean(r.approval_current),
    requireApproval: rules.requireApproval,
    rejected: Boolean(r.rejected),
    publicationCancelled: Boolean(r.publication_cancelled),
    latestPublication: r.latest_publication,
    visualGate: visualGateOf(r, rules.qualityRequired),
  };
}

const stored = (r: SnapshotRow): Lifecycle => ({ topic: r.topic_state as TopicState, validation: r.validation_state as ValidationState, draft: r.draft_state as DraftState, asset: r.asset_state as AssetState, publication: r.publication_state as PublicationState });

export type LifecycleChange = { calendarId: string; field: LifecycleField; from: string; to: string; outOfOrder: boolean };
type SyncOpts = { actor: string; reason?: string | null; detail?: Record<string, unknown>; db?: Db; requireApproval?: boolean };

async function writeChanges(db: Db, r: SnapshotRow, next: Lifecycle, opts: SyncOpts): Promise<LifecycleChange[]> {
  const cur = stored(r);
  const out: LifecycleChange[] = [];
  for (const field of LIFECYCLE_FIELDS) {
    const from = cur[field];
    const to = next[field];
    if (from === to) continue;
    const col = sql.raw(`"${COLUMN[field]}"`);
    const outOfOrder = !canTransition(field, from as never, to as never);
    // Compare-and-set: another replica that moved the field first wins, and this change is not recorded twice. The
    // change and its event row are one statement, so they commit together (Phase 02, G-RUN-4).
    const moved = rowsOf<{ calendar_id: string }>(
      await db.execute(sql`
        with moved as (update seo_editorial_calendar set ${col} = ${to}, lifecycle_at = now() where id = ${r.id} and ${col} = ${from} returning id)
        insert into seo_lifecycle_events (calendar_id, field, from_state, to_state, actor, reason, detail)
        select id, ${field}, ${from}, ${to}, ${opts.actor.slice(0, 200)}, ${opts.reason ? opts.reason.slice(0, 1000) : null}, ${JSON.stringify({ ...(opts.detail ?? {}), ...(outOfOrder ? { outOfOrder: true } : {}) })}::jsonb from moved
        returning calendar_id`),
    );
    if (!moved.length) continue;
    if (outOfOrder) {
      log.warn("editorial lifecycle change out of order", { operation: "editorial_lifecycle", outcome: `${field}:${from}->${to}` });
      recordLifecycleOutOfOrder(field);
    }
    out.push({ calendarId: r.id, field, from, to, outOfOrder });
  }
  return out;
}

/** Bring these items' five fields up to date with what happened, recording each change. Never throws for one item. */
export async function syncLifecycle(ids: string[], opts: SyncOpts): Promise<LifecycleChange[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return [];
  const db = opts.db ?? (await getDb());
  const rules = await rulesOf(db, opts.requireApproval);
  const rows = rowsOf<SnapshotRow>(await db.execute(snapshotQuery(sql`c.id = any(${`{${unique.join(",")}}`}::uuid[])`)));
  const out: LifecycleChange[] = [];
  for (const r of rows) {
    try {
      out.push(...(await writeChanges(db, r, deriveLifecycle(toSnapshot(r, rules)), opts)));
    } catch (err) {
      log.warn("editorial lifecycle not updated", { operation: "editorial_lifecycle", err });
    }
  }
  return out;
}

/**
 * The editorial tick's sweep: items whose fields can still change (not published, not cancelled), so a change that
 * moves no pipeline state (an edit that makes an approval stale, a topic validated later) is recorded too.
 */
export async function syncOpenLifecycles(opts: { db?: Db; requireApproval?: boolean; limit?: number } = {}): Promise<LifecycleChange[]> {
  const db = opts.db ?? (await getDb());
  const rules = await rulesOf(db, opts.requireApproval);
  const rows = rowsOf<SnapshotRow>(
    await db.execute(sql`${snapshotQuery(sql`(c.publication_state not in ('published', 'cancelled') or c.topic_state not in ('completed', 'cancelled')) and c.status <> 'dropped'`)} order by c.lifecycle_at limit ${opts.limit ?? 200}`),
  );
  const out: LifecycleChange[] = [];
  for (const r of rows) {
    try {
      out.push(...(await writeChanges(db, r, deriveLifecycle(toSnapshot(r, rules)), { actor: "editorial-automation", db })));
    } catch (err) {
      log.warn("editorial lifecycle not updated", { operation: "editorial_lifecycle", err });
    }
  }
  return out;
}

/** The snapshot of one item (eligibility reads it), with its stored fields. Null when the item does not exist. */
export async function lifecycleSnapshot(id: string, opts: { db?: Db; requireApproval?: boolean } = {}): Promise<{ snapshot: LifecycleSnapshot; stored: Lifecycle; derived: Lifecycle } | null> {
  const db = opts.db ?? (await getDb());
  const rules = await rulesOf(db, opts.requireApproval);
  const [r] = rowsOf<SnapshotRow>(await db.execute(snapshotQuery(sql`c.id = ${id}`)));
  if (!r) return null;
  const snapshot = toSnapshot(r, rules);
  return { snapshot, stored: stored(r), derived: deriveLifecycle(snapshot) };
}

// --- Reading ------------------------------------------------------------------------------------------------------

export type ApprovalInfo = { by: string; at: string; source: string; note: string | null; current: boolean } | null;
export type LifecycleView = Lifecycle & {
  calendarId: string;
  at: string;
  approval: ApprovalInfo;
  rejection: { by: string; at: string; reason: string | null } | null;
  validationOverride: { by: string; at: string; reason: string } | null;
  cancellation: { by: string; at: string; reason: string | null } | null;
  publicationUrl: string | null;
};

const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

/** One item's stored lifecycle, approval, rejection, override and cancellation (Phase 10's views read this). */
export async function lifecycleOf(calendarId: string, db?: Db): Promise<LifecycleView | null> {
  db ??= await getDb();
  const [r] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select c.id, c.topic_state, c.validation_state, c.draft_state, c.asset_state, c.publication_state, c.lifecycle_at,
        c.approved_by_label, c.approved_at, c.approval_source, c.approval_note,
        (${sql.raw(APPROVAL_CURRENT_SQL)}) as approval_current,
        c.rejected_by, c.rejected_at, c.rejected_reason, c.validation_override_by, c.validation_override_at, c.validation_override_reason,
        c.publication_cancelled_by, c.publication_cancelled_at, c.publication_cancelled_reason, c.publication_url
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${calendarId}`),
  );
  if (!r) return null;
  return {
    calendarId: String(r.id),
    topic: r.topic_state as TopicState,
    validation: r.validation_state as ValidationState,
    draft: r.draft_state as DraftState,
    asset: r.asset_state as AssetState,
    publication: r.publication_state as PublicationState,
    at: iso(r.lifecycle_at)!,
    approval: r.approved_at ? { by: String(r.approved_by_label ?? ""), at: iso(r.approved_at)!, source: String(r.approval_source ?? "approve"), note: (r.approval_note as string | null) ?? null, current: Boolean(r.approval_current) } : null,
    rejection: r.rejected_at ? { by: String(r.rejected_by ?? ""), at: iso(r.rejected_at)!, reason: (r.rejected_reason as string | null) ?? null } : null,
    validationOverride: r.validation_override_at ? { by: String(r.validation_override_by ?? ""), at: iso(r.validation_override_at)!, reason: String(r.validation_override_reason ?? "") } : null,
    cancellation: r.publication_cancelled_at ? { by: String(r.publication_cancelled_by ?? ""), at: iso(r.publication_cancelled_at)!, reason: (r.publication_cancelled_reason as string | null) ?? null } : null,
    publicationUrl: (r.publication_url as string | null) ?? null,
  };
}

export type LifecycleEvent = { id: number; field: LifecycleField; from: string | null; to: string; actor: string; reason: string | null; detail: Record<string, unknown>; at: string };

/** One item's lifecycle history, newest first. */
export async function listLifecycleEvents(calendarId: string, limit = 100, db?: Db): Promise<LifecycleEvent[]> {
  db ??= await getDb();
  const rows = rowsOf<{ id: string; field: LifecycleField; from_state: string | null; to_state: string; actor: string; reason: string | null; detail: unknown; at: string }>(
    await db.execute(sql`select id, field, from_state, to_state, actor, reason, detail, at from seo_lifecycle_events where calendar_id = ${calendarId} order by at desc, id desc limit ${limit}`),
  );
  return rows.map((r) => ({ id: Number(r.id), field: r.field, from: r.from_state, to: r.to_state, actor: r.actor, reason: r.reason, detail: (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail) as Record<string, unknown>, at: iso(r.at)! }));
}

/** A note in the history that changes no state (a live check, a refused attempt): from = to. */
export async function lifecycleNote(calendarId: string, field: LifecycleField, opts: { actor: string; reason: string; detail?: Record<string, unknown>; db?: Db }): Promise<void> {
  const db = opts.db ?? (await getDb());
  const col = sql.raw(`"${COLUMN[field]}"`);
  await db.execute(sql`
    insert into seo_lifecycle_events (calendar_id, field, from_state, to_state, actor, reason, detail)
    select id, ${field}, ${col}, ${col}, ${opts.actor.slice(0, 200)}, ${opts.reason.slice(0, 1000)}, ${JSON.stringify(opts.detail ?? {})}::jsonb from seo_editorial_calendar where id = ${calendarId}`);
}
