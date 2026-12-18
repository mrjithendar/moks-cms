import { sql, type SQL } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import type { DraftState, PublicationState } from "./lifecycle";

/**
 * Publishing governance (Phase 12, D-354). One policy over every way a calendar post goes live: the publish tick and
 * publish_flow, a person's Publish / Schedule in the editor, the calendar and the review queue, and a person's queued
 * publish request. The checks themselves are publicationEligibility() (eligibility.ts, D-181) and the publishing
 * transactions (publication.ts, D-340); this module adds what they bind to:
 *
 * - G-SEC-1: an article pushed from Git skips a person's approval (D-223) only when the push came from someone with
 *   publish rights (an admin's key with posts:write). A posts:draft key's push waits for an approval like any other
 *   draft, and follows the publishing policy instead of scheduling itself.
 * - Row 24 (G-QC-4): a person's queued publish request approves the post's text as it was when they asked
 *   (editorial_text_hash: everything readers see except the images); a text edit after it withdraws the request.
 * - An append-only audit of every governance event (seo_publication_audit, migration 0104): who approved which
 *   version, which version went live, what was refused and why, and every live check and follow-up.
 */

/** The brief key that records whether a Git push came from someone with publish rights. */
export const GIT_PUBLISH_RIGHTS = "git_publish_rights";

/** True for an article pushed from Git by someone with publish rights: their push is the approval (D-223, D-354). */
export function gitSelfApproved(brief: Record<string, unknown> | null | undefined): boolean {
  const b = brief ?? {};
  return b.source === "git" && b[GIT_PUBLISH_RIGHTS] === true;
}

/** The same as SQL over a calendar row aliased `c`. */
export const GIT_SELF_APPROVED_SQL = `(c.brief ->> 'source' = 'git' and c.brief ->> '${GIT_PUBLISH_RIGHTS}' = 'true')`;

/** Whether a push may stand in for a person's approval: an admin's key or session with publish rights. */
export function pushHasPublishRights(auth: { actor: { role: string }; canPublish: boolean }): boolean {
  return auth.canPublish && auth.actor.role === "admin";
}

// --- Governance status ------------------------------------------------------------------------------------------------

/**
 * The ten publishing statuses the governance policy names, derived from the existing lifecycle (D-181) without a new
 * stored state: the stored states stay the source of truth, so nothing has to be migrated or kept in step.
 */
export const GOVERNANCE_STATUSES = ["draft", "awaiting_review", "changes_requested", "approved", "scheduled", "publishing", "published", "failed", "withdrawn", "archived"] as const;
export type GovernanceStatus = (typeof GOVERNANCE_STATUSES)[number];

export const GOVERNANCE_LABELS: Record<GovernanceStatus, string> = {
  draft: "Draft",
  awaiting_review: "Awaiting review",
  changes_requested: "Changes requested",
  approved: "Approved",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  failed: "Failed",
  withdrawn: "Withdrawn",
  archived: "Archived",
};

export type GovernanceInput = {
  draft: DraftState;
  publication: PublicationState;
  /** The post's own status (draft, review, scheduled, published, archived), when it has one. */
  postStatus: string | null;
  /** A person sent the draft back (rejected_at) and nobody approved it since. */
  rejected: boolean;
  /** A person cancelled the publication, or the post was unpublished in the editor. */
  cancelled: boolean;
};

/** Map the stored lifecycle to the governance status. Pure, so the Calendar, the API and the tests share it. */
export function governanceStatus(s: GovernanceInput): GovernanceStatus {
  if (s.postStatus === "archived") return "archived";
  if (s.publication === "published") return "published";
  if (s.publication === "publishing") return "publishing";
  if (s.publication === "failed") return "failed";
  if (s.publication === "scheduled") return "scheduled";
  if (s.publication === "cancelled" || s.draft === "cancelled" || s.cancelled) return "withdrawn";
  if (s.rejected || s.draft === "rejected") return "changes_requested";
  if (s.publication === "approved" || s.draft === "approved") return "approved";
  if (s.publication === "awaiting_approval" || s.draft === "ready_for_review") return "awaiting_review";
  return "draft";
}

// --- The append-only audit ---------------------------------------------------------------------------------------------

export type AuditEvent =
  | "approved"
  | "approval_cleared"
  | "publish_requested"
  | "publish_request_withdrawn"
  | "publication_cancelled"
  | "published"
  | "publish_refused"
  | "verified"
  | "verification_failed"
  | "follow_up_done"
  | "follow_up_failed"
  | "unpublished"
  | "rolled_back";

/** The governance records' events in words, for the Publication panel (D-354). */
export const AUDIT_EVENT_LABELS: Record<AuditEvent, string> = {
  approved: "Approved",
  approval_cleared: "Approval cleared",
  publish_requested: "Publish requested",
  publish_request_withdrawn: "Publish request withdrawn",
  publication_cancelled: "Publication cancelled",
  published: "Published",
  publish_refused: "Publishing refused",
  verified: "Live page checked",
  verification_failed: "Live page check failed",
  follow_up_done: "Follow-up work done",
  follow_up_failed: "Follow-up work failed",
  unpublished: "Unpublished",
  rolled_back: "Rolled back",
};

export type AuditEntry = {
  calendarId: string;
  event: AuditEvent;
  actor: { id?: string | null; label: string };
  publicationId?: string | null;
  detail?: Record<string, unknown>;
};

type Exec = { execute: (query: SQL) => Promise<unknown> };

/**
 * created_at of a new record: the statement's clock time (clock_timestamp(), not the column default now(), which is
 * the transaction's start and gives an approval and the publication written in the same transaction the same time),
 * and always at least 1 µs after the newest record of the same item or post (`which` selects them, alias prior), so
 * their order by created_at is the order they were written in, even when the clock reads the same.
 */
export function nextAuditTime(which: SQL): SQL {
  return sql`greatest(clock_timestamp(), (select max(prior.created_at) + interval '1 microsecond' from seo_publication_audit prior where ${which}))`;
}

/**
 * Append one governance record: the item's post, its version and editorial_content_hash are read in the same statement,
 * so inside a transaction they are the values that transaction commits. Throws: a caller inside a publishing
 * transaction must fail with it (no publication without its record). created_at comes from nextAuditTime.
 */
export async function appendPublicationAudit(db: Exec, e: AuditEntry): Promise<void> {
  const detail = JSON.stringify(e.detail ?? {}).slice(0, 20_000);
  await db.execute(sql`
    insert into seo_publication_audit (calendar_id, post_id, publication_id, event, actor, actor_id, post_version, content_hash, detail, created_at)
    select c.id, c.post_id, ${e.publicationId ?? null}::uuid, ${e.event}, ${e.actor.label.slice(0, 200)}, ${e.actor.id ?? null}, p.version,
      case when p.id is null then null else editorial_content_hash(p.id) end, ${detail}::jsonb,
      ${nextAuditTime(sql`prior.calendar_id = c.id or (c.post_id is not null and prior.post_id = c.post_id)`)}
    from seo_editorial_calendar c left join post p on p.id = c.post_id where c.id = ${e.calendarId}::uuid`);
}

/** appendPublicationAudit for records outside a publishing transaction: a failure is logged, never thrown. */
export async function notePublicationAudit(db: Exec, e: AuditEntry): Promise<void> {
  try {
    await appendPublicationAudit(db, e);
  } catch (err) {
    log.warn("publication audit record not written", { operation: "editorial_governance", outcome: e.event, err });
  }
}

/**
 * A change to a live post approved as a draft rather than through its calendar item (D-354 follow-up): an optimization
 * draft, a content-maintenance correction (Phase 13, trigger "maintenance") or an automatic link draft, and their
 * rollbacks. The record names the draft and its post, with the post's version and editorial_content_hash read in the
 * same statement (inside the publishing transaction: the values it commits). calendar_id is the draft's item, if any.
 */
export type DraftAuditEntry = {
  draftId: string;
  postId: string;
  event: Extract<AuditEvent, "approved" | "published" | "verified" | "verification_failed" | "rolled_back">;
  actor: { id?: string | null; label: string };
  detail?: Record<string, unknown>;
};

/** Throws, like appendPublicationAudit: inside a publishing transaction no change goes live without its record. */
export async function appendDraftAudit(db: Exec, e: DraftAuditEntry): Promise<void> {
  const detail = JSON.stringify(e.detail ?? {}).slice(0, 20_000);
  await db.execute(sql`
    insert into seo_publication_audit (calendar_id, post_id, draft_id, event, actor, actor_id, post_version, content_hash, detail, created_at)
    select (select calendar_id from seo_drafts where id = ${e.draftId}::uuid), p.id, ${e.draftId}::uuid, ${e.event}, ${e.actor.label.slice(0, 200)},
      ${e.actor.id ?? null}, p.version, editorial_content_hash(p.id), ${detail}::jsonb, ${nextAuditTime(sql`prior.post_id = p.id`)}
    from post p where p.id = ${e.postId}::uuid`);
}

/** appendDraftAudit outside a publishing transaction: a failure is logged, never thrown. */
export async function noteDraftAudit(db: Exec, e: DraftAuditEntry): Promise<void> {
  try {
    await appendDraftAudit(db, e);
  } catch (err) {
    log.warn("publication audit record not written", { operation: "seo_publish", outcome: e.event, err });
  }
}

/** A post's governance history across its calendar item and its drafts, newest first (server-side paged). */
export async function publicationAuditOfPost(postId: string, opts: { limit?: number; before?: string | null; db?: Db } = {}): Promise<(AuditRecord & { draftId: string | null })[]> {
  const db = opts.db ?? (await getDb());
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = rowsOf<{ id: string; event: AuditEvent; actor: string; post_id: string | null; draft_id: string | null; publication_id: string | null; post_version: number | null; content_hash: string | null; detail: Record<string, unknown> | null; created_at: string | Date }>(
    await db.execute(sql`
      select id, event, actor, post_id, draft_id, publication_id, post_version, content_hash, detail, created_at from seo_publication_audit
      where post_id = ${postId}::uuid and (${opts.before ?? null}::timestamptz is null or created_at < ${opts.before ?? null}::timestamptz)
      order by created_at desc, id desc limit ${limit}`),
  );
  return rows.map((r) => ({
    id: r.id,
    event: r.event,
    actor: r.actor,
    postId: r.post_id,
    draftId: r.draft_id,
    publicationId: r.publication_id,
    postVersion: r.post_version === null ? null : Number(r.post_version),
    contentHash: r.content_hash,
    detail: r.detail ?? {},
    at: new Date(r.created_at).toISOString(),
  }));
}

export type AuditRecord = {
  id: string;
  event: AuditEvent;
  actor: string;
  postId: string | null;
  publicationId: string | null;
  postVersion: number | null;
  contentHash: string | null;
  detail: Record<string, unknown>;
  at: string;
};

/** The item's governance history, newest first (server-side paged). */
export async function publicationAuditOf(calendarId: string, opts: { limit?: number; before?: string | null; db?: Db } = {}): Promise<AuditRecord[]> {
  const db = opts.db ?? (await getDb());
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = rowsOf<{ id: string; event: AuditEvent; actor: string; post_id: string | null; publication_id: string | null; post_version: number | null; content_hash: string | null; detail: Record<string, unknown> | null; created_at: string | Date }>(
    await db.execute(sql`
      select id, event, actor, post_id, publication_id, post_version, content_hash, detail, created_at from seo_publication_audit
      where calendar_id = ${calendarId}::uuid and (${opts.before ?? null}::timestamptz is null or created_at < ${opts.before ?? null}::timestamptz)
      order by created_at desc, id desc limit ${limit}`),
  );
  return rows.map((r) => ({
    id: r.id,
    event: r.event,
    actor: r.actor,
    postId: r.post_id,
    publicationId: r.publication_id,
    postVersion: r.post_version === null ? null : Number(r.post_version),
    contentHash: r.content_hash,
    detail: r.detail ?? {},
    at: new Date(r.created_at).toISOString(),
  }));
}
