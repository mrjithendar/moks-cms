import { sql } from "drizzle-orm";
import { topicAssessmentOf, type TopicAssessment } from "./opportunity";
import { DEFAULT_OPPORTUNITY_WEIGHTS, opportunityWeightsOf, type OpportunityWeights } from "./ranking-policy";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { CallbackError } from "../seo-agent/callbacks";
import { topicTitle } from "./titles";
import { candidateOf, type TopicCandidate } from "./discovery";
import { trashTopicOrItem, type TrashResult } from "./trash";
import type { Actor } from "../posts";
import { istDateOf } from "../seo-intel/calendar";
import { topicSourceKey } from "./source-labels";

/**
 * Editorial → Topics (D-213, KAN-63): every topic in one list, whatever happened to it, by its lifecycle
 * stage: what validation decided while it is a topic, then what its calendar item and draft are doing once it is on the
 * calendar. Each topic has exactly one stage, and each stage belongs to exactly one filter, so "All" is the sum of the
 * filters except Trash (D-220), which All leaves out (tests/editorial-topic-lifecycle.test.ts).
 *
 * Pure apart from listTopics / deleteTopic / archiveTopic, which read and write the database.
 */

export type TopicStage =
  | "not_validated"
  | "valid"
  | "invalid"
  | "held"
  | "failed"
  | "rejected"
  | "routed"
  | "expired"
  | "removed"
  | "planned"
  | "drafting"
  | "draft_failed"
  | "approved"
  | "scheduled"
  | "review"
  | "checks_failed"
  | "published"
  | "archived"
  | "trashed";

export type TopicFilterId = "all" | "not_validated" | "valid" | "invalid" | "scheduled" | "review" | "checks_failed" | "published" | "held" | "failed" | "rejected" | "routed" | "expired" | "archived" | "trash";

/**
 * The filters, in the order the page draws them. `more`: behind "More". Ids are part of the address other pages link
 * to (?status=, e.g. the calendar's automation overview): keep them.
 */
export const TOPIC_FILTERS: readonly { id: Exclude<TopicFilterId, "all">; label: string; stages: readonly TopicStage[]; more?: boolean }[] = [
  { id: "not_validated", label: "Not validated", stages: ["not_validated"] },
  { id: "valid", label: "Valid", stages: ["valid"] },
  { id: "invalid", label: "Invalid", stages: ["invalid"] },
  { id: "scheduled", label: "Scheduled", stages: ["planned", "drafting", "draft_failed", "approved", "scheduled"] },
  { id: "review", label: "Ready to review", stages: ["review"] },
  // D-222: the article's checks failed (calendar state validation_failed); it is not ready for a person to approve.
  { id: "checks_failed", label: "Validation failed", stages: ["checks_failed"] },
  { id: "published", label: "Published", stages: ["published"] },
  { id: "held", label: "Held", stages: ["held"], more: true },
  // The topic validation run itself errored (validation_status failed); "Validation failed" is the article's checks.
  { id: "failed", label: "Validation error", stages: ["failed"], more: true },
  { id: "rejected", label: "Rejected", stages: ["rejected", "removed"], more: true },
  { id: "routed", label: "Sent to update an article", stages: ["routed"], more: true },
  { id: "expired", label: "Expired", stages: ["expired"], more: true },
  { id: "archived", label: "Archived", stages: ["archived"], more: true },
  // D-220: in the trash with its calendar item and article; not counted under All.
  { id: "trash", label: "Trash", stages: ["trashed"], more: true },
];

/** The pill on each row. `tone`: how it is drawn. */
export const STAGE_LABELS: Record<TopicStage, { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  not_validated: { label: "Not validated", tone: "neutral" },
  valid: { label: "Valid", tone: "success" },
  invalid: { label: "Invalid", tone: "danger" },
  held: { label: "Held", tone: "warning" },
  failed: { label: "Validation error", tone: "danger" },
  rejected: { label: "Rejected", tone: "neutral" },
  routed: { label: "Update an article", tone: "info" },
  expired: { label: "Expired", tone: "neutral" },
  removed: { label: "Removed from the calendar", tone: "neutral" },
  planned: { label: "Planned", tone: "info" },
  drafting: { label: "Drafting", tone: "info" },
  draft_failed: { label: "Draft failed", tone: "danger" },
  approved: { label: "Approved", tone: "success" },
  scheduled: { label: "Scheduled", tone: "success" },
  review: { label: "Ready to review", tone: "warning" },
  checks_failed: { label: "Validation failed", tone: "danger" },
  published: { label: "Published", tone: "success" },
  archived: { label: "Archived", tone: "neutral" },
  trashed: { label: "In the trash", tone: "danger" },
};

/** The ids the page used before D-213 (?status=new …), so old links keep working. */
const LEGACY_FILTERS: Record<string, TopicFilterId> = { new: "not_validated", on_calendar: "scheduled", calendar: "scheduled" };

export function topicFilter(raw: string | undefined | null): TopicFilterId {
  if (!raw) return "all";
  if (raw === "all" || TOPIC_FILTERS.some((f) => f.id === raw)) return raw as TopicFilterId;
  return LEGACY_FILTERS[raw] ?? "all";
}

export const filterOfStage = (stage: TopicStage): Exclude<TopicFilterId, "all"> => TOPIC_FILTERS.find((f) => f.stages.includes(stage))!.id;

/** What a topic's calendar item is doing (null while the topic is not on the calendar). */
export type TopicCalendar = {
  id: string;
  /** D-280: the item's title, which Topics shows once the topic is on the calendar (it follows the post's title). */
  title?: string | null;
  status: string;
  pipelineState: string | null;
  pipelineNote: string | null;
  targetDate: string | null;
  targetTime: string | null;
  postId: string | null;
  postStatus: string | null;
  /** The newest draft waiting for a person in the review queue, if any. */
  reviewDraftId: string | null;
  category: string | null;
};

const REVIEW_STATES = new Set(["ready_for_review"]);
const DRAFTING_STATES = new Set(["article_research", "article_drafted", "images_generated"]);
const DRAFT_FAILED_STATES = new Set(["research_failed", "generation_failed", "image_generation_failed", "publish_failed"]);

/** A topic's one stage. null: hidden everywhere (a person deleted it). */
export function stageOf(t: { status: string; validationStatus: string; calendarId?: string | null }, cal: TopicCalendar | null): TopicStage | null {
  if (t.status === "deleted") return null;
  if (t.status === "archived") return "archived";
  if (t.status === "trashed") return "trashed";
  // Only a scheduled topic follows its calendar item: a calendar idea sent back to discovery (status new, D-178) keeps
  // the id of the item it came from, which is dropped.
  if (t.status === "scheduled") {
    if (!cal || cal.status === "dropped" || cal.pipelineState === "cancelled") return "removed";
    if (cal.status === "published" || cal.pipelineState === "published" || cal.postStatus === "published") return "published";
    if (REVIEW_STATES.has(cal.pipelineState ?? "")) return "review";
    if (cal.pipelineState === "validation_failed") return "checks_failed";
    if (DRAFT_FAILED_STATES.has(cal.pipelineState ?? "")) return "draft_failed";
    if (DRAFTING_STATES.has(cal.pipelineState ?? "")) return "drafting";
    if (cal.pipelineState === "scheduled" || cal.postStatus === "scheduled") return "scheduled";
    if (cal.pipelineState === "content_validated") return "approved";
    return "planned";
  }
  if (t.status === "routed") return "routed";
  if (t.status === "expired") return "expired";
  if (t.validationStatus === "invalid") return "invalid";
  if (t.status === "rejected") return "rejected";
  if (t.validationStatus === "valid") return "valid";
  if (t.validationStatus === "held") return "held";
  if (t.validationStatus === "failed") return "failed";
  return "not_validated";
}

export type TopicRow = TopicCandidate & {
  stage: TopicStage;
  filter: Exclude<TopicFilterId, "all">;
  calendar: TopicCalendar | null;
  firstSeenDay: string;
  /** D-343: the validation outcome, record, twelve checks and opportunity score (under the owner's current weights). */
  assessment?: TopicAssessment;
};

export type TopicSort = "seen" | "newest" | "score" | "publish";

export type TopicQuery = { status?: TopicFilterId; q?: string; source?: string; category?: string; from?: string; to?: string; sort?: TopicSort; page?: number; pageSize?: number };

/** How many topics are read at most (the newest by last seen); the page says so when there are more. */
export const TOPIC_READ_LIMIT = 5000;

const dayOf = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};

/** The owner's opportunity weights (Topic ranking → Opportunity score); the defaults when they cannot be read. */
async function currentOpportunityWeights(): Promise<OpportunityWeights> {
  try {
    return opportunityWeightsOf(await (await import("./ranking")).getRankingSettings());
  } catch {
    return { ...DEFAULT_OPPORTUNITY_WEIGHTS };
  }
}

/** Every topic not deleted (newest TOPIC_READ_LIMIT), with its calendar item, stage and filter. `ids`: just those. */
export async function readTopics(opts: { ids?: string[] } = {}, db?: Db): Promise<{ rows: TopicRow[]; truncated: boolean }> {
  db ??= await getDb();
  const only = opts.ids ? (opts.ids.length ? sql`and t.id in (${sql.join(opts.ids.map((id) => sql`${id}`), sql`, `)})` : sql`and false`) : sql``;
  const raw = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select t.*, c.id as cal_id, c.title as cal_title, c.status as cal_status, c.pipeline_state as cal_pipeline_state, c.pipeline_note as cal_pipeline_note,
        c.target_date as cal_target_date, c.target_time as cal_target_time, c.post_id as cal_post_id, c.category as cal_category,
        p.status as cal_post_status,
        (select d.id from seo_drafts d where d.calendar_id = c.id and d.status = 'ready_for_review' order by d.created_at desc limit 1) as cal_review_draft_id
      from seo_topic_candidates t
      left join seo_editorial_calendar c on c.id = t.calendar_id
      left join post p on p.id = c.post_id and p.deleted_at is null
      where t.status <> 'deleted' ${only}
      order by t.last_seen_at desc
      limit ${TOPIC_READ_LIMIT + 1}`),
  );
  const rows: TopicRow[] = [];
  const weights = await currentOpportunityWeights();
  for (const r of raw.slice(0, TOPIC_READ_LIMIT)) {
    const t = candidateOf(r);
    const calendar: TopicCalendar | null = r.cal_id
      ? {
          id: String(r.cal_id),
          title: (r.cal_title as string | null) ?? null,
          status: String(r.cal_status),
          pipelineState: (r.cal_pipeline_state as string | null) ?? null,
          pipelineNote: (r.cal_pipeline_note as string | null) ?? null,
          targetDate: dayOf(r.cal_target_date),
          targetTime: r.cal_target_time ? String(r.cal_target_time).slice(0, 5) : null,
          postId: (r.cal_post_id as string | null) ?? null,
          postStatus: (r.cal_post_status as string | null) ?? null,
          reviewDraftId: (r.cal_review_draft_id as string | null) ?? null,
          category: (r.cal_category as string | null) ?? null,
        }
      : null;
    const stage = stageOf(t, calendar);
    if (!stage) continue;
    const assessment = topicAssessmentOf({ status: t.status, validationStatus: t.validationStatus, validation: r.validation }, weights);
    rows.push({ ...t, stage, filter: filterOfStage(stage), calendar, firstSeenDay: istDateOf(t.firstSeenAt), assessment }); // the editorial time zone's day, as every other date here (KAN-104)
  }
  return { rows, truncated: raw.length > TOPIC_READ_LIMIT };
}

/**
 * D-280 (KAN-118): the one title Topics shows. On the calendar: the item's title, which the post's title keeps in step
 * (so Topics, Calendar and the post agree). Before that: a person's topic as written, a discovered one's improved title.
 */
export function shownTitle(t: TopicRow): string {
  const cal = t.calendar && t.calendar.status !== "dropped" ? t.calendar : null;
  return cal?.title || topicTitle(t);
}

const scoreOf = (t: TopicRow) => t.score ?? t.validationScore ?? -1;
const publishOf = (t: TopicRow) => t.calendar?.targetDate ?? (t.scheduledFor ? t.scheduledFor.slice(0, 10) : null);

/** Filters (but not the status), counts per filter, then the status, sort and page. Pure. */
export function queryTopics(all: TopicRow[], q: TopicQuery) {
  const text = (q.q ?? "").trim().toLowerCase();
  const matching = all.filter(
    (t) =>
      (!text || [t.title, t.improvedTitle ?? "", t.calendar?.title ?? "", ...t.keywords].join(" ").toLowerCase().includes(text)) &&
      (!q.source || t.sources.some((s) => topicSourceKey(s) === q.source)) &&
      (!q.category || (t.calendar?.category ?? t.category) === q.category) &&
      (!q.from || t.firstSeenDay >= q.from) &&
      (!q.to || t.firstSeenDay <= q.to),
  );
  const counts = Object.fromEntries(TOPIC_FILTERS.map((f) => [f.id, 0])) as Record<Exclude<TopicFilterId, "all">, number>;
  for (const t of matching) counts[t.filter]++;
  const status = q.status ?? "all";
  // All leaves out the trash (D-220), as Posts' lists do.
  const shown = status === "all" ? matching.filter((t) => t.filter !== "trash") : matching.filter((t) => t.filter === status);
  const sort = q.sort ?? "seen";
  const by: Record<TopicSort, (a: TopicRow, b: TopicRow) => number> = {
    seen: (a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt),
    newest: (a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt),
    score: (a, b) => scoreOf(b) - scoreOf(a) || b.lastSeenAt.localeCompare(a.lastSeenAt),
    publish: (a, b) => (publishOf(a) ?? "9999").localeCompare(publishOf(b) ?? "9999") || b.lastSeenAt.localeCompare(a.lastSeenAt),
  };
  const sorted = [...shown].sort(by[sort]);
  const pageSize = q.pageSize ?? 50;
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const page = Math.min(Math.max(1, q.page ?? 1), pages);
  return { counts: { all: matching.length - counts.trash, ...counts }, total: sorted.length, page, pages, rows: sorted.slice((page - 1) * pageSize, page * pageSize) };
}

export async function listTopics(q: TopicQuery = {}, db?: Db) {
  const { rows, truncated } = await readTopics({}, db);
  return { ...queryTopics(rows, q), truncated };
}

async function oneTopic(id: string, db: Db): Promise<TopicRow> {
  const [t] = (await readTopics({ ids: [id] }, db)).rows;
  if (!t) throw new CallbackError("Topic not found.", 404, "not_found");
  return t;
}

export type TopicDeleteResult = { deleted: true; calendarId: string | null } & Partial<TrashResult>;

/**
 * Topics → Delete since D-220 (KAN-106): the topic goes to the trash with its calendar item and its article, draft or
 * published (trash.ts). Restore or Delete forever from Topics → More → Trash. Before D-220 (D-213) the topic was deleted
 * for good and a published topic could not be deleted.
 */
export async function deleteTopic(id: string, actor: Actor, db?: Db): Promise<TopicDeleteResult> {
  db ??= await getDb();
  const t = await oneTopic(id, db);
  const r = await trashTopicOrItem({ topicId: t.id }, actor);
  return { deleted: true, ...r, calendarId: r.calendarId };
}

/** Topics → Archive / Unarchive: a published topic is put away from the lists (its article stays live), or back. */
export async function archiveTopic(id: string, archive: boolean, actor: Actor, db?: Db): Promise<void> {
  db ??= await getDb();
  const t = await oneTopic(id, db);
  if (archive && t.stage !== "published") throw new CallbackError("Only a published topic can be archived; delete or reject another one.", 409, "not_published");
  if (!archive && t.stage !== "archived") throw new CallbackError("This topic is not archived.", 409, "conflict");
  await db.execute(sql`update seo_topic_candidates set status = ${archive ? "archived" : "scheduled"}, updated_at = now() where id = ${id}`);
  await audit({ id: actor.id, label: actor.label }, archive ? "editorial.topic.archive" : "editorial.topic.unarchive", id, {});
}
