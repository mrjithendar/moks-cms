import { sql, type SQL } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { calendarSourceSql } from "./source-sql";
import { editorialTimeZone } from "./pipeline";
import { addLocalDays, zonedParts } from "./zoned";
import type { TopicStage } from "./topic-lifecycle";

/**
 * The unified Calendar read model (D-305, redesign Phase 3): one record per piece of content, from the topic that
 * discovery found to the post that went live, so Calendar → the content list, its counts and the weekly planner read
 * the same rows.
 *
 * Which record a piece of content is:
 * - a calendar item that is live or in the trash (`c:<id>`), with the one topic shown for it: its scheduled topic,
 *   else the one seen last (a calendar item linked from more than one topic shows once; the other topics are hidden);
 * - a topic with no live calendar item (`t:<id>`): not on the calendar yet, or taken off it.
 *
 * Every filter, the sort and the paging run in SQL: a page is one query (rows with the total from a window count) and
 * the counts are one more, whatever the number of items (tests/editorial-workspace.test.ts).
 */

export type WorkspaceStage = TopicStage | "unscheduled";

/** The status filters in the order the count line draws them, then the ones the line leaves out. */
export const BUCKETS = [
  { id: "new", label: "New Topics", stages: ["not_validated"] },
  { id: "validated", label: "Validated", stages: ["valid", "unscheduled"] },
  { id: "in_progress", label: "In Progress", stages: ["drafting"] },
  { id: "awaiting_review", label: "Awaiting Review", stages: ["review"] },
  { id: "scheduled", label: "Scheduled", stages: ["planned", "approved", "scheduled"] },
  { id: "published", label: "Published", stages: ["published"] },
  { id: "failed", label: "Failed", stages: ["draft_failed", "checks_failed"] },
  { id: "invalid", label: "Invalid topics", stages: ["invalid", "held", "failed"] },
  { id: "closed", label: "Closed", stages: ["rejected", "routed", "expired", "removed", "archived"] },
  { id: "trashed", label: "Trash", stages: ["trashed"] },
] as const satisfies readonly { id: string; label: string; stages: readonly WorkspaceStage[] }[];

export type BucketId = (typeof BUCKETS)[number]["id"];
/**
 * `active` (the default list, "Open items"): the topics that passed validation and everything on the calendar, so
 * neither a topic still waiting for validation (New Topics) nor one the validator turned down, held or could not
 * judge (Invalid topics, KAN-239) shows there, nor what is closed or trashed. `all`: everything but the trash.
 */
export type StatusFilter = BucketId | "active" | "all";
/** The buckets the Calendar's summary counts (informational only since Phase 03, D-342: the list's Status filter filters). */
export const COUNT_LINE: readonly BucketId[] = ["new", "validated", "in_progress", "awaiting_review", "scheduled", "published", "failed", "invalid"];
/** The summary's names for them, the owner's words (Phase 03): New, Valid, In Progress, Awaiting Review, Scheduled, Published, Failed. */
export const SUMMARY_LABEL: Readonly<Partial<Record<BucketId, string>>> = {
  new: "New",
  validated: "Valid",
  in_progress: "In Progress",
  awaiting_review: "Awaiting Review",
  scheduled: "Scheduled",
  published: "Published",
  failed: "Failed",
  invalid: "Invalid topics",
};
/** The buckets the default list leaves out (KAN-239: only validated topics and calendar items show by default). */
const OUT_OF_ACTIVE: readonly BucketId[] = ["new", "invalid", "closed", "trashed"];

export const bucketOf = (stage: WorkspaceStage): BucketId => BUCKETS.find((b) => (b.stages as readonly string[]).includes(stage))!.id;

export const STAGE_LABEL: Record<WorkspaceStage, { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  not_validated: { label: "Not validated", tone: "neutral" },
  held: { label: "Held", tone: "warning" },
  valid: { label: "Valid", tone: "success" },
  unscheduled: { label: "No date yet", tone: "info" },
  invalid: { label: "Invalid", tone: "danger" },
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
  checks_failed: { label: "Checks failed", tone: "danger" },
  published: { label: "Published", tone: "success" },
  archived: { label: "Archived", tone: "neutral" },
  trashed: { label: "In the trash", tone: "danger" },
};

/** The 18 workflow stages of the spec, in order. Row details hide a stage with nothing recorded for the item. */
export const WORKFLOW_STAGES = [
  { id: "topic_discovery", label: "Topic Discovery" },
  { id: "topic_validation", label: "Topic Validation" },
  { id: "topic_ranking", label: "Topic Ranking" },
  { id: "scheduling", label: "Scheduling" },
  { id: "seo_research", label: "SEO Research" },
  { id: "content_research", label: "Content Research" },
  { id: "article_writing", label: "Article Writing" },
  { id: "featured_image_generation", label: "Featured Image Generation" },
  { id: "article_image_generation", label: "Article Image Generation" },
  { id: "infographic_generation", label: "Infographic Generation" },
  { id: "diagram_generation", label: "Diagram Generation" },
  { id: "lab_verification", label: "Lab Verification" },
  { id: "factual_verification", label: "Factual Verification" },
  { id: "quality_validation", label: "Quality Validation" },
  { id: "editorial_approval", label: "Editorial Approval" },
  { id: "publishing", label: "Publishing" },
  { id: "promotion", label: "Promotion" },
  { id: "performance_monitoring", label: "Performance Monitoring" },
] as const;
export type WorkflowStageId = (typeof WORKFLOW_STAGES)[number]["id"];
export const WORKFLOW_STAGE_LABEL = Object.fromEntries(WORKFLOW_STAGES.map((s) => [s.id, s.label])) as Record<WorkflowStageId, string>;

/** The stages the list can be filtered by: the ones an item's current state can be in. */
export const CURRENT_WORKFLOW_STAGES: readonly WorkflowStageId[] = [
  "topic_validation",
  "topic_ranking",
  "scheduling",
  "content_research",
  "article_writing",
  "featured_image_generation",
  "quality_validation",
  "editorial_approval",
  "publishing",
  "performance_monitoring",
];

export const SORTS = {
  updated: "Last updated",
  scheduled: "Scheduled date",
  priority: "Priority",
  score: "Score",
  title: "Title",
  newest: "Newest",
  type: "Type",
  category: "Category",
  source: "Source",
  validation: "Validation",
  stage: "Workflow stage",
} as const;
export type WorkspaceSort = keyof typeof SORTS;

/**
 * A record's priority (Phase 03, D-342): the band of its topic score, the same bands the scheduling flow stores on a
 * topic (lib/editorial/topic-flows.ts): high from 0.7, medium from 0.4, low below. No score, no priority.
 */
export const PRIORITIES = { high: "High", medium: "Medium", low: "Low" } as const;
export type Priority = keyof typeof PRIORITIES;
export const priorityOf = (score: number | null): Priority | null => (score === null || !Number.isFinite(score) ? null : score >= 0.7 ? "high" : score >= 0.4 ? "medium" : "low");
export const VALIDATIONS = { new: "Not validated", valid: "Valid", invalid: "Invalid", held: "Held", failed: "Validation error", none: "No topic" } as const;
export type ValidationFilter = keyof typeof VALIDATIONS;
export const CONTENT_TYPES = { article: "Article", news: "News" } as const;
export type ContentType = keyof typeof CONTENT_TYPES;

export type WorkspaceQuery = {
  status?: StatusFilter;
  q?: string;
  validation?: ValidationFilter;
  category?: string;
  type?: ContentType;
  source?: string;
  stage?: WorkflowStageId;
  /** Scheduled date range, YYYY-MM-DD in the site's time zone, inclusive. */
  from?: string;
  to?: string;
  author?: string;
  /** One record (`c:<uuid>` / `t:<uuid>`): the row a person opened, wherever the list's filters put it. */
  key?: string;
  sort?: WorkspaceSort;
  page?: number;
  pageSize?: number;
};

export type WorkspaceRow = {
  key: string;
  calendarId: string | null;
  topicId: string | null;
  title: string;
  stage: WorkspaceStage;
  bucket: BucketId;
  workflowStage: WorkflowStageId | null;
  contentType: ContentType;
  category: string | null;
  source: string;
  validation: string | null;
  score: number | null;
  /** The band of `score` (priorityOf). */
  priority: Priority | null;
  /** The day it publishes (its post's time when scheduled or live, else its planned date), in the site's time zone. */
  scheduledDate: string | null;
  scheduledTime: string | null;
  updatedAt: string;
  authorId: string | null;
  authorName: string | null;
  postId: string | null;
  postStatus: string | null;
  pipelineState: string | null;
  pipelineNote: string | null;
  /** May its date be moved on the planner (dragging only changes the date; D-305). */
  movable: boolean;
};

export type WorkspacePage = { rows: WorkspaceRow[]; total: number; page: number; pageSize: number; pages: number };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGE_SIZES = [25, 50, 100] as const;

const pick = <T extends string>(v: string | undefined | null, allowed: readonly T[]): T | undefined => (v && (allowed as readonly string[]).includes(v) ? (v as T) : undefined);
const STATUS_IDS: readonly StatusFilter[] = ["active", "all", ...BUCKETS.map((b) => b.id)];

/** The query from the page's address (?status=&q=&validation=…): anything unknown is dropped, never an error. */
export function parseWorkspaceQuery(sp: Record<string, string | string[] | undefined>): Required<Pick<WorkspaceQuery, "status" | "sort" | "page" | "pageSize">> & WorkspaceQuery {
  const one = (k: string) => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
  };
  const size = Number(one("size"));
  const page = Math.max(1, Math.floor(Number(one("page")) || 1));
  const q = one("q")?.slice(0, 200);
  const category = one("category");
  const source = one("source");
  const author = one("author");
  return {
    status: pick(one("status"), STATUS_IDS) ?? "active",
    q,
    validation: pick(one("validation"), Object.keys(VALIDATIONS) as ValidationFilter[]),
    category: category && /^[a-z0-9-]{1,60}$/.test(category) ? category : undefined,
    type: pick(one("type"), Object.keys(CONTENT_TYPES) as ContentType[]),
    source: source && /^[a-z0-9_]{1,40}$/.test(source) ? source : undefined,
    stage: pick(one("stage"), CURRENT_WORKFLOW_STAGES),
    from: one("from") && DAY.test(one("from")!) ? one("from") : undefined,
    to: one("to") && DAY.test(one("to")!) ? one("to") : undefined,
    author: author && author.length <= 100 ? author : undefined,
    sort: pick(one("sort"), Object.keys(SORTS) as WorkspaceSort[]) ?? "updated",
    page,
    pageSize: (PAGE_SIZES as readonly number[]).includes(size) ? size : 25,
  };
}

const DRAFTING = "('article_research', 'article_drafted', 'images_generated')";
const DRAFT_FAILED = "('research_failed', 'generation_failed', 'image_generation_failed', 'publish_failed')";

/**
 * Every record with its stage and columns (no filter yet). The stage rules are lifecycle.stageOf's (Topics), in SQL:
 * a calendar record follows its calendar item, a topic record what validation decided. An item with no date yet is
 * `unscheduled` (Topics calls it planned).
 */
function baseSql(tz: string): SQL {
  const calSource = calendarSourceSql("c", { splitAi: true }); // Ask the Blog and Promotion apart (D-322)
  // A topic's first source key, a Git article's topic (kind calendar, ref git) as "git" (source-labels.topicSourceKey).
  const topicSource = sql.raw(
    `(select case when s ->> 'kind' = 'calendar' and s ->> 'ref' = 'git' then 'git' else s ->> 'kind' end from jsonb_array_elements(case when jsonb_typeof(t.sources) = 'array' then t.sources else '[]'::jsonb end) s limit 1)`,
  );
  const persons = sql.raw(`(jsonb_typeof(t.signals -> 'manual') = 'object' or jsonb_typeof(t.signals -> 'edited') in ('object', 'array'))`);
  const topicTitle = sql`(case when ${persons} then t.title else coalesce(nullif(t.improved_title, ''), t.title) end)`;
  const news = sql.raw(`(p.collection = 'news' or c.brief ->> 'collection' = 'news' or c.brief ->> 'intent' = 'news' or c.brief ->> 'source' = 'news' or coalesce(t.time_sensitive, false))`);
  const live = sql.raw(`(c.status <> 'dropped' or c.trashed_at is not null)`);
  return sql`
    with linked as (
      select distinct on (t.calendar_id) t.id, t.calendar_id from seo_topic_candidates t
      where t.calendar_id is not null and t.status <> 'deleted'
      order by t.calendar_id, (t.status = 'scheduled') desc, t.last_seen_at desc
    ),
    recs as (
      select 'c:' || c.id::text as key, c.id::text as calendar_id, t.id::text as topic_id, c.title,
        case
          when c.trashed_at is not null or t.status = 'trashed' then 'trashed'
          when t.status = 'archived' then 'archived'
          when c.pipeline_state = 'cancelled' then 'removed'
          when c.status = 'published' or c.pipeline_state = 'published' or p.status = 'published' then 'published'
          when c.pipeline_state = 'ready_for_review' then 'review'
          when c.pipeline_state = 'validation_failed' then 'checks_failed'
          when c.pipeline_state in ${sql.raw(DRAFT_FAILED)} then 'draft_failed'
          when c.pipeline_state in ${sql.raw(DRAFTING)} then 'drafting'
          when c.pipeline_state = 'scheduled' or p.status = 'scheduled' then 'scheduled'
          when c.pipeline_state = 'content_validated' then 'approved'
          when c.target_date is null then 'unscheduled'
          else 'planned'
        end as stage,
        case when ${news} then 'news' else 'article' end as content_type,
        coalesce(c.category, t.category) as category,
        case when t.id is not null and ${topicSource} is not null and ${topicSource} <> 'calendar' then ${topicSource} else ${calSource} end as source,
        t.validation_status as validation,
        coalesce(t.score, case when jsonb_typeof(c.brief -> 'topic' -> 'score') = 'number' then (c.brief -> 'topic' ->> 'score')::double precision end) as score,
        case when p.status in ('scheduled', 'published') and p.published_at is not null then to_char(p.published_at at time zone ${tz}, 'YYYY-MM-DD') else c.target_date::text end as scheduled_date,
        case when p.status in ('scheduled', 'published') and p.published_at is not null then to_char(p.published_at at time zone ${tz}, 'HH24:MI') else to_char(c.target_time, 'HH24:MI') end as scheduled_time,
        greatest(c.updated_at, c.pipeline_at, t.updated_at, p.updated_at) as updated_at,
        coalesce(c.created_at, t.first_seen_at) as created_at,
        coalesce(c.owner_id, p.author_id) as author_id,
        c.post_id::text as post_id, p.status as post_status, c.pipeline_state, c.pipeline_note
      from seo_editorial_calendar c
      left join linked l on l.calendar_id = c.id
      left join seo_topic_candidates t on t.id = l.id
      left join post p on p.id = c.post_id and p.deleted_at is null
      where ${live}
      union all
      select 't:' || t.id::text, null, t.id::text, ${topicTitle},
        case
          when t.status = 'archived' then 'archived'
          when t.status = 'trashed' then 'trashed'
          when t.status = 'scheduled' then 'removed'
          when t.status = 'routed' then 'routed'
          when t.status = 'expired' then 'expired'
          when t.validation_status = 'invalid' then 'invalid'
          when t.status = 'rejected' then 'rejected'
          when t.validation_status = 'valid' then 'valid'
          when t.validation_status = 'held' then 'held'
          when t.validation_status = 'failed' then 'failed'
          else 'not_validated'
        end,
        case when t.time_sensitive then 'news' else 'article' end,
        t.category, coalesce(${topicSource}, 'unknown'), t.validation_status, t.score,
        null, null, t.updated_at, t.first_seen_at, null, null, null, null, null
      from seo_topic_candidates t
      where t.status <> 'deleted'
        and not exists (select 1 from seo_editorial_calendar c where c.id = t.calendar_id and ${live})
    ),
    staged as (
      select r.*,
        case
          when r.stage in ('not_validated', 'held', 'failed', 'invalid', 'rejected') then 'topic_validation'
          when r.stage = 'valid' then 'topic_ranking'
          when r.stage = 'published' then 'performance_monitoring'
          when r.stage in ('removed', 'routed', 'expired', 'archived', 'trashed') then null
          when r.pipeline_state in ('article_research', 'research_failed') then 'content_research'
          when r.pipeline_state = 'generation_failed' then 'article_writing'
          when r.pipeline_state in ('article_drafted', 'image_generation_failed') then 'featured_image_generation'
          when r.pipeline_state in ('images_generated', 'validation_failed') then 'quality_validation'
          when r.pipeline_state = 'ready_for_review' then 'editorial_approval'
          when r.pipeline_state in ('content_validated', 'scheduled', 'publish_failed') or r.stage = 'scheduled' then 'publishing'
          else 'scheduling'
        end as workflow_stage
      from recs r
    )`;
}

const stagesOf = (status: StatusFilter): readonly string[] => {
  if (status === "active") return BUCKETS.filter((b) => !OUT_OF_ACTIVE.includes(b.id)).flatMap((b) => b.stages);
  if (status === "all") return BUCKETS.filter((b) => b.id !== "trashed").flatMap((b) => b.stages);
  return BUCKETS.find((b) => b.id === status)!.stages;
};

const inList = (xs: readonly string[]) => sql`(${sql.join(xs.map((x) => sql`${x}`), sql`, `)})`;

/** The WHERE for every filter but the status (the counts use it as is, the list adds the status). */
function filterSql(f: WorkspaceQuery): SQL {
  const parts: SQL[] = [sql`true`];
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    parts.push(sql`s.title ilike ${like}`);
  }
  if (f.validation === "none") parts.push(sql`s.topic_id is null`);
  else if (f.validation) parts.push(sql`s.validation = ${f.validation}`);
  if (f.category) parts.push(sql`s.category = ${f.category}`);
  if (f.type) parts.push(sql`s.content_type = ${f.type}`);
  if (f.source) parts.push(sql`s.source = ${f.source}`);
  if (f.stage) parts.push(sql`s.workflow_stage = ${f.stage}`);
  if (f.from) parts.push(sql`s.scheduled_date >= ${f.from}`);
  if (f.to) parts.push(sql`s.scheduled_date <= ${f.to}`);
  if (f.author) parts.push(sql`s.author_id = ${f.author}`);
  if (f.key) parts.push(sql`s.key = ${f.key}`);
  return sql.join(parts, sql` and `);
}

const ORDER: Record<WorkspaceSort, SQL> = {
  updated: sql`s.updated_at desc nulls last, s.key`,
  scheduled: sql`s.scheduled_date asc nulls last, s.scheduled_time asc nulls first, s.key`,
  score: sql`s.score desc nulls last, s.updated_at desc, s.key`,
  priority: sql`s.score desc nulls last, s.updated_at desc, s.key`,
  type: sql`s.content_type, s.updated_at desc, s.key`,
  category: sql`s.category asc nulls last, s.updated_at desc, s.key`,
  source: sql`s.source, s.updated_at desc, s.key`,
  validation: sql`s.validation asc nulls last, s.updated_at desc, s.key`,
  // In the workflow's own order (discovery first, publication last), not by name.
  stage: sql`array_position(${sql.raw(`array[${WORKFLOW_STAGES.map((w) => `'${w.id}'`).join(",")}]::text[]`)}, s.workflow_stage) asc nulls last, s.updated_at desc, s.key`,
  title: sql`lower(s.title), s.key`,
  newest: sql`s.created_at desc nulls last, s.key`,
};

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : new Date(0).toISOString());

function rowOf(r: Record<string, unknown>): WorkspaceRow {
  const stage = String(r.stage) as WorkspaceStage;
  const postStatus = (r.post_status as string | null) ?? null;
  return {
    key: String(r.key),
    calendarId: (r.calendar_id as string | null) ?? null,
    topicId: (r.topic_id as string | null) ?? null,
    title: String(r.title ?? ""),
    stage,
    bucket: bucketOf(stage),
    workflowStage: (r.workflow_stage as WorkflowStageId | null) ?? null,
    contentType: r.content_type === "news" ? "news" : "article",
    category: (r.category as string | null) ?? null,
    source: String(r.source ?? "unknown"),
    validation: (r.validation as string | null) ?? null,
    score: r.score === null || r.score === undefined ? null : Number(r.score),
    priority: priorityOf(r.score === null || r.score === undefined ? null : Number(r.score)),
    scheduledDate: (r.scheduled_date as string | null) ?? null,
    scheduledTime: (r.scheduled_time as string | null) ?? null,
    updatedAt: iso(r.updated_at),
    authorId: (r.author_id as string | null) ?? null,
    authorName: (r.author_name as string | null) ?? null,
    postId: (r.post_id as string | null) ?? null,
    postStatus,
    pipelineState: (r.pipeline_state as string | null) ?? null,
    pipelineNote: (r.pipeline_note as string | null) ?? null,
    movable: Boolean(r.calendar_id) && canMoveDate({ stage, postStatus }),
  };
}

/** Only a calendar item whose post is not scheduled or live may be dragged to another day (the date only, D-305). */
export function canMoveDate(r: { stage: WorkspaceStage; postStatus: string | null }): boolean {
  if (r.postStatus === "scheduled" || r.postStatus === "published") return false;
  return !["published", "scheduled", "trashed", "archived", "removed"].includes(r.stage);
}

/** One page of the list, with the total for the same filters. One query. */
export async function queryWorkspace(f: WorkspaceQuery, db?: Db): Promise<WorkspacePage> {
  db ??= await getDb();
  const pageSize = Math.min(Math.max(f.pageSize ?? 25, 1), 500);
  const page = Math.max(f.page ?? 1, 1);
  const status = f.status ?? "active";
  const raw = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      ${baseSql(editorialTimeZone())}
      select s.*, coalesce(nullif(u.name, ''), u.email) as author_name, count(*) over () as total
      from staged s left join "user" u on u.id = s.author_id
      where s.stage in ${inList(stagesOf(status))} and ${filterSql(f)}
      order by ${ORDER[f.sort ?? "updated"]}
      limit ${pageSize} offset ${(page - 1) * pageSize}`),
  );
  let total = raw.length ? Number(raw[0]!.total) : 0;
  if (!raw.length && page > 1) {
    // Past the last page (an address kept after items moved on): say how many there are, show none.
    const [c] = rowsOf<{ n: number }>(
      await db.execute(sql`${baseSql(editorialTimeZone())} select count(*)::int as n from staged s where s.stage in ${inList(stagesOf(status))} and ${filterSql(f)}`),
    );
    total = Number(c?.n ?? 0);
  }
  return { rows: raw.map(rowOf), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/**
 * Addresses from before the workspace (D-306) still land on the right list: ?phase=scheduled|unscheduled|published|all,
 * ?draft=ready (drafts to review) and ?due=past (dated items whose date passed). Their other keys (q, source…) are kept.
 */
export function legacyWorkspaceParams(sp: Record<string, string | undefined>, today: string): Record<string, string | undefined> {
  if (sp.status) return sp;
  const out: Record<string, string | undefined> = { ...sp };
  if (sp.draft === "ready") out.status = "awaiting_review";
  else if (sp.due === "past") {
    out.status = "scheduled";
    out.to = addLocalDays(today, -1);
  } else if (sp.phase === "scheduled") out.status = "scheduled";
  else if (sp.phase === "unscheduled") out.status = "validated";
  else if (sp.phase === "published") out.status = "published";
  else if (sp.phase === "all") out.status = "all";
  return out;
}

/** One record by its key (`c:<uuid>` / `t:<uuid>`), trashed ones included, or null (a second query only for the trash). */
export async function workspaceRow(key: string, db?: Db): Promise<WorkspaceRow | null> {
  const k = parseKey(key);
  if (!k) return null;
  const one = (status: StatusFilter) => queryWorkspace({ status, key: `${k.kind}:${k.id}`, pageSize: 1 }, db).then((r) => r.rows[0] ?? null);
  return (await one("all")) ?? (await one("trashed"));
}

/** How many records each bucket holds under every filter but the status. One query. */
export async function workspaceCounts(f: WorkspaceQuery, db?: Db): Promise<Record<BucketId, number>> {
  db ??= await getDb();
  const rows = rowsOf<{ stage: WorkspaceStage; n: number }>(
    await db.execute(sql`${baseSql(editorialTimeZone())} select s.stage, count(*)::int as n from staged s where ${filterSql(f)} group by s.stage`),
  );
  const out = Object.fromEntries(BUCKETS.map((b) => [b.id, 0])) as Record<BucketId, number>;
  for (const r of rows) out[bucketOf(r.stage)] += Number(r.n);
  return out;
}

/** The items the planner shows from `from` to `to` (inclusive): live calendar items with a date in the range. */
export async function plannerItems(from: string, to: string, db?: Db): Promise<WorkspaceRow[]> {
  if (!DAY.test(from) || !DAY.test(to)) return [];
  const { rows } = await queryWorkspace({ status: "all", from, to, sort: "scheduled", pageSize: 500 }, db);
  return rows.filter((r) => r.calendarId);
}

export type FilterOptions = { categories: string[]; sources: string[]; authors: { id: string; name: string }[] };

/** What the filter dropdowns offer: the categories and sources records have, and the people who can own an item. */
export async function filterOptions(db?: Db): Promise<FilterOptions> {
  db ??= await getDb();
  const [cats, srcs, users] = await Promise.all([
    db.execute(sql`${baseSql(editorialTimeZone())} select distinct s.category as v from staged s where s.category is not null order by 1`),
    db.execute(sql`${baseSql(editorialTimeZone())} select distinct s.source as v from staged s where s.source is not null order by 1`),
    db.execute(sql`select id, coalesce(nullif(name, ''), email) as name from "user" where role in ('admin', 'author') order by 2`),
  ]);
  return {
    categories: rowsOf<{ v: string }>(cats).map((r) => r.v),
    sources: rowsOf<{ v: string }>(srcs).map((r) => r.v),
    authors: rowsOf<{ id: string; name: string }>(users),
  };
}

/** The Monday of the week holding `day` (the site's weeks run Monday to Sunday). */
export function weekOf(day: string): { start: string; end: string; days: string[] } {
  const d = new Date(`${day}T00:00:00Z`);
  const start = addLocalDays(day, -((d.getUTCDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => addLocalDays(start, i));
  return { start, end: days[6]!, days };
}

export const todayInSiteZone = (now = new Date()) => zonedParts(now, editorialTimeZone()).date;

/** A record key from the address (`c:<uuid>` or `t:<uuid>`), or null. */
export function parseKey(raw: string | undefined | null): { kind: "c" | "t"; id: string } | null {
  const m = /^([ct]):(.+)$/.exec(raw ?? "");
  if (!m || !UUID.test(m[2]!)) return null;
  return { kind: m[1] as "c" | "t", id: m[2]!.toLowerCase() };
}

/** Which workflow stage a flow run belongs to (row details' stage list). */
export const FLOW_STAGE: Record<string, WorkflowStageId> = {
  find_content_topics_flow: "topic_discovery",
  validate_calendar_topic_flow: "topic_validation",
  schedule_topic_flow: "topic_ranking",
  content_research_agent_flow: "content_research",
  draft_topic_flow: "article_writing",
  image_generation_flow: "featured_image_generation",
  add_images_to_draft_flow: "article_image_generation",
  editorial_quality_flow: "quality_validation",
  visual_auditor_flow: "quality_validation",
  claim_verification_flow: "quality_validation",
  reverify_published_flow: "lab_verification",
  promotion_flow: "promotion",
  editorial_feedback_flow: "performance_monitoring",
};

/** Which workflow stage a calendar event (a pipeline state the item entered) belongs to. */
export const EVENT_STAGE: Record<string, WorkflowStageId> = {
  topic_selected: "scheduling",
  calendar_created: "scheduling",
  article_research: "content_research",
  research_failed: "content_research",
  article_drafted: "article_writing",
  generation_failed: "article_writing",
  images_generated: "featured_image_generation",
  image_generation_failed: "featured_image_generation",
  content_validated: "quality_validation",
  validation_failed: "quality_validation",
  ready_for_review: "editorial_approval",
  scheduled: "publishing",
  publish_failed: "publishing",
  published: "publishing",
};

export type StageRun = {
  runId: string;
  flow: string;
  status: string;
  step: string | null;
  error: string | null;
  attempt: number;
  maxAttempts: number;
  startedAt: string;
  finishedAt: string | null;
};
export type StageEvent = { state: string; note: string | null; actor: string; at: string };
export type StageSummary = {
  id: WorkflowStageId;
  label: string;
  status: "running" | "succeeded" | "failed" | "cancelled" | "queued" | "done";
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  runs: StageRun[];
  events: StageEvent[];
};

const FAILED_EVENT = /_failed$/;

/**
 * An item's workflow stages from what was recorded: its flow runs (by calendar item, topic or draft) and the pipeline
 * states it entered. Stages with no record are left out (Decisions, Dec 15). Pure: the queries are in rowDetailRecords.
 */
export function summarizeStages(runs: StageRun[], events: StageEvent[]): StageSummary[] {
  const out: StageSummary[] = [];
  for (const s of WORKFLOW_STAGES) {
    const r = runs.filter((x) => FLOW_STAGE[x.flow] === s.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const e = events.filter((x) => EVENT_STAGE[x.state] === s.id).sort((a, b) => b.at.localeCompare(a.at));
    if (!r.length && !e.length) continue;
    const latest = r[0];
    let status: StageSummary["status"];
    if (latest) status = latest.status === "succeeded" ? "succeeded" : latest.status === "failed" || latest.status === "timed_out" ? "failed" : latest.status === "cancelled" ? "cancelled" : latest.status === "queued" ? "queued" : latest.status === "running" || latest.status === "retrying" ? "running" : "done";
    else status = FAILED_EVENT.test(e[0]!.state) ? "failed" : "done";
    const starts = [...r.map((x) => x.startedAt), ...e.map((x) => x.at)].sort();
    const ends = [...r.map((x) => x.finishedAt).filter((x): x is string => Boolean(x)), ...e.map((x) => x.at)].sort();
    const startedAt = starts[0] ?? null;
    const completedAt = status === "running" || status === "queued" ? null : (ends[ends.length - 1] ?? null);
    out.push({
      id: s.id,
      label: s.label,
      status,
      startedAt,
      completedAt,
      durationMs: startedAt && completedAt ? Math.max(0, new Date(completedAt).getTime() - new Date(startedAt).getTime()) : null,
      runs: r,
      events: e,
    });
  }
  return out;
}

/** The flow runs and pipeline events of one record, newest first (two queries, only for the row a person opened). */
export async function rowDetailRecords(ids: { calendarId: string | null; topicId: string | null }, db?: Db): Promise<{ runs: StageRun[]; events: StageEvent[] }> {
  db ??= await getDb();
  const cal = ids.calendarId;
  const topic = ids.topicId;
  const runs = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select r.run_id::text as run_id, r.flow_name, r.status, r.current_step, r.error, r.attempt, r.max_attempts, r.started_at, r.finished_at
      from seo_flow_runs r
      where (${cal}::text is not null and r.calendar_ids @> array[${cal}::text])
        or (${topic}::text is not null and r.topic_ids @> array[${topic}::text])
        or (${cal}::text is not null and r.draft_id in (select d.id from seo_drafts d where d.calendar_id = ${cal}::uuid))
      order by r.started_at desc limit 100`),
  ).map(
    (r): StageRun => ({
      runId: String(r.run_id),
      flow: String(r.flow_name),
      status: String(r.status),
      step: (r.current_step as string | null) ?? null,
      error: r.error ? String(r.error).slice(0, 500) : null,
      attempt: Number(r.attempt ?? 1),
      maxAttempts: Number(r.max_attempts ?? 1),
      startedAt: iso(r.started_at),
      finishedAt: r.finished_at ? iso(r.finished_at) : null,
    }),
  );
  const events = cal
    ? rowsOf<Record<string, unknown>>(
        await db.execute(sql`select state, note, actor, at from seo_calendar_events where calendar_id = ${cal}::uuid order by at desc limit 100`),
      ).map((e): StageEvent => ({ state: String(e.state), note: (e.note as string | null) ?? null, actor: String(e.actor), at: iso(e.at) }))
    : [];
  return { runs, events };
}
