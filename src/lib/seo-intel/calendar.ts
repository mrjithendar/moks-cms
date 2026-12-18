import { sql } from "drizzle-orm";
import { z } from "zod";
import { WRITING_FORMAT_KEYS } from "../editorial/writing";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { site } from "@/config/site";
import { syncCalendarStatus } from "../editorial/calendar-status";
import { fitTitle, titleField } from "../editorial/titles";
import { validTimeZone, zonedParts } from "../editorial/zoned";
import { createPost, type Actor } from "../posts";
import { loadArticles } from "./data";
import { intentOf, outlineFor, queryTerms, relatedArticles, themeOf } from "./editorial";
import { uniqueNotes } from "./handoff";
import { mlIntentFor } from "./ml";
import { addDays, isDay } from "./sqlutil";

/**
 * Editorial calendar (owner request 2026-11-18). An item is in one of three phases, shown and filtered as such:
 *
 *   unscheduled → scheduled (has a date) → published (its post is published)
 *
 * There is no approval step: an item is worked on by generating its draft (a CMS draft post the SEO agent
 * researches and writes), improving that draft, and scheduling it. "published" is never set by hand: it follows the linked post.
 * Deleting an item hides it (status "dropped") and keeps its fingerprint, so the suggestion engine does not add it
 * again. The stored `status` column keeps its old values for this reason and for history; the UI reads `phase`.
 * Since D-188 that status never contradicts the item's pipeline state (lib/editorial/calendar-status.ts).
 * Scheduling the post itself is calendar-schedule.ts (a person's action) or the editorial pipeline under the admin's
 * publishing policy (lib/editorial/pipeline.ts, D-148), which also keeps each item's pipeline state and history.
 */
export const STATUSES = ["suggested", "approved", "drafting", "in_review", "published", "dropped"] as const;
export type CalStatus = (typeof STATUSES)[number];
export const PHASES = ["unscheduled", "scheduled", "published"] as const;
export type Phase = (typeof PHASES)[number];

/**
 * Where an item came from, for the filter: Search Console demand, the ML query clusters, Google Analytics, X topic
 * spikes, the news desk, the AI (reader questions on Ask the Blog, the Promotion crew's ideas), topic discovery, the
 * editorial engine, a person, or a post pushed from Git. Labels: lib/editorial/source-labels.ts.
 */
export type Source = "measured" | "ml" | "analytics" | "x" | "news" | "ai" | "editorial" | "discovery" | "manual" | "git";

/**
 * The state of an item's draft:
 * - none: no post (never generated, or its post was deleted or trashed);
 * - outline: a draft post holding only the generated outline (the agent has not written it, or is not configured);
 * - writing / failed: the SEO agent is writing it, or its last attempt failed;
 * - ready: a draft (or "in review") post with real content;
 * - scheduled / published: the post is scheduled, or published.
 */
export type DraftState = "none" | "outline" | "writing" | "failed" | "ready" | "scheduled" | "published";

/** The first line of the outline post createDraftFromItem writes; a post that still starts with it is not written yet. */
export const OUTLINE_MARKER = "> Draft created from the SEO editorial calendar";
export const isOutline = (body: string | null | undefined) => (body ?? "").trimStart().startsWith(OUTLINE_MARKER);

export class CalendarError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * The editorial time zone: the site's (site.json `timeZone`; Asia/Kolkata for jithendar.com, which these helpers were
 * written for, hence their names). Asia/Kolkata when the site's is missing or unknown.
 */
const zone = () => validTimeZone(site.timeZone) ?? "Asia/Kolkata";

/** Today in the editorial time zone, as YYYY-MM-DD. */
export const istToday = (now = new Date()) => zonedParts(now, zone()).date;

/** Date (YYYY-MM-DD) in the editorial time zone for a UTC ISO timestamp. */
export const istDateOf = (iso: string) => zonedParts(new Date(iso), zone()).date;

/** Time (HH:MM, 24-hour) in the editorial time zone for a UTC ISO timestamp. */
export const istTimeOf = (iso: string) => zonedParts(new Date(iso), zone()).time;

/** Date (YYYY-MM-DD) and time (HH:MM) now in the editorial time zone. */
export const istNow = (now = new Date()) => {
  const p = zonedParts(now, zone());
  return { date: p.date, time: p.time };
};

/**
 * KAN-170: an item is overdue once its planned slot has passed and its post is neither scheduled nor published. The
 * slot is the planned date and, when one is set, its time: an item planned for 09:00 today is overdue at 18:25 today
 * (production 2026-12-16: four of the day's slots had passed unflagged). An item with no time is overdue from the
 * next day, as before. Both sides are wall-clock values in the editorial time zone, so plain string comparison holds.
 */
export function pastPlannedSlot(
  targetDate: string | null,
  targetTime: string | null,
  draft: string,
  now: { date: string; time: string },
): boolean {
  if (!targetDate || draft === "scheduled" || draft === "published") return false;
  if (targetDate < now.date) return true;
  return targetDate === now.date && !!targetTime && targetTime <= now.time;
}

/** Monday of the week that holds `day` (YYYY-MM-DD), as YYYY-MM-DD. */
export const weekStartOf = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Time of day for a scheduled item, 24-hour HH:MM, in the editorial time zone. */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const createSchema = z.object({
  /** D-280: at most 110 characters, the post's limit (titleTooLong says how many were given). */
  title: titleField(),
  category: z.string().trim().regex(/^[a-z0-9-]{1,60}$/).optional(),
  targetDate: z.string().refine(isDay, "Use YYYY-MM-DD").optional(),
  targetTime: z.string().regex(TIME, "Use HH:MM (24-hour)").optional(),
  notes: z.string().trim().max(2000).optional(),
  /** The search query the article should rank for (Keywords → Plan in calendar, or typed); the writer and the publish checks use it. */
  primaryKeyword: z.string().trim().max(120).optional(),
});
const text = (max: number) => z.string().trim().max(max);
const list = (n: number, max: number) => z.array(z.string().trim().min(1).max(max)).max(n);
/** The editable parts of an item's brief (editorial calendar, scheduled and unscheduled). */
export const briefPatch = z
  .object({
    gap: text(1000),
    audience: text(300),
    intent: text(100),
    supportingQueries: list(30, 200),
    outline: list(30, 200),
    codeExamples: list(20, 300),
    diagrams: list(20, 300),
    readingTimeMinutes: z.union([z.number().int().min(1).max(120), z.null()]),
    notes: text(4000),
    /** The search query the article should rank for (D-151 planning sets it; a person can set or change it, D-164). */
    primaryKeyword: text(120),
    /** The author's own first-hand material for the writer (what was built, real commands, results, opinions). */
    authorNotes: text(6000),
    /** D-346: the content format the writer uses (lib/editorial/writing.ts); empty: the writer infers it. */
    format: z.union([z.enum(WRITING_FORMAT_KEYS), z.literal("")]),
  })
  .partial()
  .strict();

export const patchSchema = z
  .object({
    ownerId: z.union([z.string().min(1).max(100), z.null()]).optional(),
    postId: z.union([z.string().uuid(), z.null()]).optional(),
    title: titleField().optional(),
    category: z.union([z.string().trim().regex(/^[a-z0-9-]{1,60}$/, "Use a category slug (a-z, 0-9, -)"), z.null()]).optional(),
    cluster: z.union([z.string().trim().max(200), z.null()]).optional(),
    /** Brief fields, merged into the stored brief (other keys such as source are kept). */
    brief: briefPatch.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to change.");

type Row = Record<string, unknown>;

/** An item's source as the Calendar shows it; the same rule in SQL: lib/editorial/source-sql.ts (D-283). */
export const sourceOf = (r: Row): Source => {
  const source = String(((r.brief as { source?: string } | null) ?? {}).source ?? "");
  if (source === "ml") return "ml";
  if (source === "analytics") return "analytics";
  if (source === "x") return "x";
  if (source === "news") return "news";
  if (source === "discovery") return "discovery";
  if (source === "ask" || source === "promotion") return "ai";
  if (source === "manual") return "manual";
  if (source === "git") return "git";
  return String(r.kind) === "measured" ? "measured" : "editorial";
};

function draftStateOf(r: Row): DraftState {
  const post = r.post_status as string | null;
  if (r.status === "published" || post === "published") return "published";
  if (post === "scheduled") return "scheduled";
  const agent = r.agent_status as string | null;
  if (agent === "generating") return "writing";
  if (!post) return "none";
  if (isOutline(r.post_head as string | null)) return agent === "generation_failed" ? "failed" : "outline";
  return "ready";
}

export type EvidenceItem = { metric: string; period?: string; value?: number | null; valueText?: string; source?: string };
export type AgentFlag = { code?: string; severity: "error" | "warning"; message: string };

const parseFlags = (raw: unknown): AgentFlag[] => {
  const arr = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  if (!Array.isArray(arr)) return [];
  const normalized = arr
    .filter((f): f is { code?: unknown; severity?: unknown; message?: unknown } => !!f && typeof f === "object" && typeof (f as { message?: unknown }).message === "string")
    .map((f): AgentFlag => ({
      code: typeof f.code === "string" ? f.code : undefined,
      severity: f.severity === "error" ? "error" : "warning",
      message: String(f.message),
    }));
  return uniqueNotes(normalized);
};

const shape = (r: Row, now = istNow()) => {
  const draft = draftStateOf(r);
  const targetDate = r.target_date ? String(r.target_date).slice(0, 10) : null;
  const targetTime = r.target_time ? String(r.target_time).slice(0, 5) : null;
  const postScheduledFor = r.post_status === "scheduled" && r.post_published_at ? new Date(String(r.post_published_at)).toISOString() : null;
  const publishedAt = r.published_at ? new Date(String(r.published_at)).toISOString() : null;
  // Effective date/time shown on the calendar grid (IST): keeps editor-scheduled and editor-published posts on the right day.
  const calendarDate =
    draft === "scheduled" && postScheduledFor
      ? istDateOf(postScheduledFor)
      : draft === "published" && publishedAt
        ? istDateOf(publishedAt)
        : targetDate;
  const calendarTime =
    draft === "scheduled" && postScheduledFor
      ? istTimeOf(postScheduledFor)
      : draft === "published" && publishedAt
        ? (targetTime ?? istTimeOf(publishedAt))
        : targetTime;
  /** Its planned slot has passed and its post is neither scheduled nor published: it needs a new date, a draft or a decision. */
  const overdue = pastPlannedSlot(targetDate, targetTime, draft, now);
  const rawFlags = Array.isArray(r.agent_flags) ? (r.agent_flags as { severity?: string }[]) : [];
  const flagDetails = parseFlags(r.agent_flags);
  return {
    id: String(r.id),
    title: String(r.title),
    status: String(r.status) as CalStatus,
    phase: (draft === "published" ? "published" : targetDate || draft === "scheduled" ? "scheduled" : "unscheduled") as Phase,
    source: sourceOf(r),
    kind: String(r.kind),
    category: (r.category as string | null) ?? null,
    cluster: (r.cluster as string | null) ?? null,
    priorityScore: Number(r.priority_score),
    priorityBand: String(r.priority_band),
    targetDate,
    targetTime,
    calendarDate,
    calendarTime,
    overdue,
    ownerId: (r.owner_id as string | null) ?? null,
    ownerName: (r.owner_name as string | null) ?? null,
    recommendationId: (r.recommendation_id as string | null) ?? null,
    postId: (r.post_id as string | null) ?? null,
    postTitle: (r.post_title as string | null) ?? null,
    postStatus: (r.post_status as string | null) ?? null,
    postPath: r.post_slug ? `/${r.post_collection}/${r.post_slug}` : null,
    postScheduledFor,
    draft,
    agentFailure: (r.agent_failure as string | null) ?? null,
    agentRunStep: (r.agent_run_step as string | null) ?? null,
    agentStartedAt: r.agent_started_at ? new Date(String(r.agent_started_at)).toISOString() : null,
    flagErrors: rawFlags.filter((f) => f.severity === "error").length,
    flagWarnings: rawFlags.filter((f) => f.severity !== "error").length,
    flagDetails,
    scheduleNote: (r.schedule_note as string | null) ?? null,
    /** Where the item is in the editorial pipeline (lib/editorial/pipeline.ts PIPELINE_STATES) and why. */
    pipelineState: String(r.pipeline_state ?? "calendar_created"),
    pipelineNote: (r.pipeline_note as string | null) ?? null,
    pipelineAt: r.pipeline_at ? new Date(String(r.pipeline_at)).toISOString() : null,
    /** Who controls the schedule: null (nobody yet), "automation" (the publishing policy) or "person". */
    scheduleOrigin: (r.schedule_origin as string | null) ?? null,
    lastPublishError: (r.last_publish_error as string | null) ?? null,
    brief: (r.brief as Record<string, unknown>) ?? {},
    evidence: (Array.isArray(r.evidence) ? r.evidence : []) as EvidenceItem[],
    publishedAt,
    clicksSincePublish: r.clicks_since === null || r.clicks_since === undefined ? null : Number(r.clicks_since),
    ga4Engaged28d: r.ga4_engaged_28d === null || r.ga4_engaged_28d === undefined ? null : Number(r.ga4_engaged_28d),
    createdAt: r.created_at ? new Date(String(r.created_at)).toISOString() : null,
  };
};
export type CalendarItem = ReturnType<typeof shape>;

/**
 * Sync "published" from linked posts (the only way an item becomes published). A deleted (dropped) item stays deleted:
 * deleting a published item keeps its live post, and it must not come back as published (KAN-104).
 * An item's article drafts still waiting for review, or failed, once its post is live are closed as superseded: the
 * post was published another way (the editor, the publishing policy), and the review queue showed them for weeks
 * (KAN-104: vLLM since 12-04, CI/CD tools since 12-13).
 */
async function syncPublished(itemId?: string) {
  const db = await getDb();
  const scope = itemId ? sql`and c.id = ${itemId}` : sql``;
  await db.execute(sql`
    update seo_editorial_calendar c set status = 'published', published_at = p.published_at, pipeline_state = 'published', pipeline_note = null, pipeline_at = now(), updated_at = now()
    from post p where p.id = c.post_id and p.status = 'published' and p.deleted_at is null and c.status not in ('published', 'dropped') ${scope}`);
  await db.execute(sql`
    update seo_drafts d set status = 'superseded', failure_reason = ${PUBLISHED_ELSEWHERE}, updated_at = now()
    from seo_editorial_calendar c join post p on p.id = c.post_id
    where d.calendar_id = c.id and d.article_id = p.id and d.kind = 'new_article' and d.status in ('ready_for_review', 'generation_failed')
      and p.status = 'published' and p.deleted_at is null and p.published_at > d.created_at ${scope}`);
}

export const PUBLISHED_ELSEWHERE = "The article was published while this draft waited: closed so the review queue no longer lists it. Its post is live; edit it there.";

/**
 * Keep each item's link to its post true (the worker tick runs it for every item; a write path such as
 * createDraftFromItem runs it before it acts; reads never do, KAN-170):
 * - a link to a post that was deleted or is in the trash is cleared (the item then offers "Generate draft" again,
 *   instead of a draft link that answers "not found");
 * - an item without a post is linked to the one live post with the same title, if exactly one and no other item has
 *   it (a draft or published post written by hand for that idea);
 * - an item follows its post to published.
 */
export async function reconcileCalendar(itemId?: string) {
  const db = await getDb();
  const cScope = itemId ? sql`and c.id = ${itemId}` : sql``;
  const plainScope = itemId ? sql`and id = ${itemId}` : sql``;
  const c2Scope = itemId ? sql`and c2.id = ${itemId}` : sql``;
  await db.execute(sql`
    update seo_editorial_calendar c set post_id = null, updated_at = now()
    where c.post_id is not null and c.status <> 'published' and c.trashed_at is null ${cScope}
      and not exists (select 1 from post p where p.id = c.post_id and p.deleted_at is null)`);
  // An item without a post is not being drafted or reviewed: its stored status goes back to "approved" (planned, no
  // draft), so history, filters and the health check no longer call it "in review" with nothing to review (two items
  // stayed drafting / in_review for days after their posts were deleted, 2026-11-11 and 11-18). A draft the agent is
  // writing has its post already, so it is never touched.
  await db.execute(sql`
    update seo_editorial_calendar set status = 'approved', updated_at = now()
    where post_id is null and status in ('drafting', 'in_review') ${plainScope}`);
  await db.execute(sql`
    update seo_editorial_calendar c set post_id = m.id, updated_at = now()
    from (
      select c2.id as item_id, min(p.id::text)::uuid as id from seo_editorial_calendar c2
      join post p on lower(btrim(p.title)) = lower(btrim(c2.title)) and p.deleted_at is null
      where c2.post_id is null and c2.status not in ('dropped', 'published') ${c2Scope}
        and not exists (select 1 from seo_editorial_calendar o where o.post_id = p.id)
      group by c2.id having count(*) = 1
    ) m
    where c.id = m.item_id`);
  await syncPublished(itemId);
  // D-188: a status that contradicts the pipeline state (a writer that set it without moving the state) follows it.
  await syncCalendarStatus(db, itemId ? sql`c.id = ${itemId}` : undefined);
}

const SELECT_ITEM_SQL = sql`
  select c.*, u.name as owner_name, p.title as post_title, p.status as post_status, p.collection as post_collection, p.slug as post_slug,
    p.published_at as post_published_at, left(p.body, 200) as post_head,
    sd.status as agent_status, sd.flags as agent_flags, sd.failure_reason as agent_failure,
    fr.current_step as agent_run_step, fr.started_at as agent_started_at,
    case when c.status = 'published' and c.post_id is not null then
      (select sum(g.clicks)::float8 from seo_gsc_page_daily g join seo_url_map m on m.url = g.page where m.article_id = c.post_id and g.search_type = 'web' and g.date >= c.published_at::date)
    else null end as clicks_since,
    case when c.status = 'published' and c.post_id is not null then
      (select sum(g.engaged_sessions)::float8 from seo_ga4_page_daily g join seo_url_map m on m.url = g.landing_page where m.article_id = c.post_id and g.date >= current_date - 28)
    else null end as ga4_engaged_28d
  from seo_editorial_calendar c left join "user" u on u.id = c.owner_id left join post p on p.id = c.post_id and p.deleted_at is null
  left join lateral (select d.id, d.status, d.flags, d.failure_reason from seo_drafts d where d.calendar_id = c.id and d.kind = 'new_article' order by d.created_at desc limit 1) sd on true
  left join lateral (select r.current_step, r.started_at from seo_flow_runs r where sd.status = 'generating' and r.draft_id = sd.id order by r.started_at desc limit 1) fr on true`;

/** Active items (unscheduled + scheduled) are never truncated by old published rows; published items keep latest 500 + range. */
const ACTIVE_LIMIT = 1000;
const PUBLISHED_LIMIT = 500;

/**
 * The calendar as stored. Read only (KAN-170, D-398): it used to reconcile first and so rewrote rows on every GET
 * (G-PERF-1); the worker's tick reconciles now (scheduler.ts calendarReconcileTick, every 30 s), and the query below
 * already hides a post that was deleted or trashed (the join requires deleted_at is null).
 */
export async function listCalendar(opts: { from?: string; to?: string; status?: string } = {}) {
  const db = await getDb();
  const now = istNow();
  let rows: Row[];
  let truncated = false;
  if (opts.status && (STATUSES as readonly string[]).includes(opts.status)) {
    rows = rowsOf<Row>(
      await db.execute(sql`
        ${SELECT_ITEM_SQL}
        where c.status = ${opts.status}
        order by c.target_date nulls last, c.target_time nulls last, c.priority_score desc limit ${ACTIVE_LIMIT + 1}`),
    );
    if (rows.length > ACTIVE_LIMIT) {
      truncated = true;
      rows = rows.slice(0, ACTIVE_LIMIT);
    }
  } else {
    // Load active items (unscheduled + scheduled) separately from published history so unscheduled ideas are never crowded out.
    const active = rowsOf<Row>(
      await db.execute(sql`
        ${SELECT_ITEM_SQL}
        where c.status not in ('dropped', 'published')
        order by c.target_date nulls last, c.target_time nulls last, c.priority_score desc limit ${ACTIVE_LIMIT + 1}`),
    );
    const pub = rowsOf<Row>(
      await db.execute(sql`
        ${SELECT_ITEM_SQL}
        where c.status = 'published'
        order by coalesce(c.published_at, c.updated_at) desc nulls last limit ${PUBLISHED_LIMIT + 1}`),
    );
    if (active.length > ACTIVE_LIMIT || pub.length > PUBLISHED_LIMIT) truncated = true;
    rows = [...active.slice(0, ACTIVE_LIMIT), ...pub.slice(0, PUBLISHED_LIMIT)];
  }
  const items = rows.map((r) => shape(r, now));
  const inRange = (d: string | null) => d !== null && (!opts.from || d >= opts.from) && (!opts.to || d <= opts.to);
  return {
    scheduled: items.filter((i) => inRange(i.calendarDate)),
    unscheduled: items.filter((i) => i.phase === "unscheduled"),
    all: items,
    truncated,
  };
}

/** One item as the calendar shows it, or undefined. Read only, like listCalendar (KAN-170). */
export async function getItem(id: string): Promise<CalendarItem | undefined> {
  const db = await getDb();
  const [row] = rowsOf<Row>(
    await db.execute(sql`
      ${SELECT_ITEM_SQL}
      where c.id = ${id} and c.status <> 'dropped' limit 1`),
  );
  return row ? shape(row, istNow()) : undefined;
}

export type CreateItemMeta = {
  fingerprint?: string;
  source?: string;
  kind?: "measured" | "editorial_idea";
  cluster?: string | null;
  priorityScore?: number;
  priorityBand?: string;
  brief?: Record<string, unknown>;
  evidence?: EvidenceItem[];
  /** Who or what added it, for the item's history (default: its source). */
  actor?: string;
  /** The ranked topic it was made from (D-151): recorded as a "topic_selected" step before "calendar_created". */
  selected?: { candidateId: string; score: number | null; method: string | null; explanation: string | null };
  /** The item's owner (a user id; the caller checks it is an admin or an author). Their account writes its draft. */
  ownerId?: string | null;
};

/** Atomic insert with optional fingerprint (returns null on fingerprint conflict). */
export async function createItemWithMeta(input: z.output<typeof createSchema>, meta: CreateItemMeta = {}, tx?: Db): Promise<string | null> {
  const db = tx ?? (await getDb());
  const brief = { notes: input.notes ?? "", ...(input.primaryKeyword ? { primaryKeyword: input.primaryKeyword } : {}), ...(meta.brief ?? {}), source: meta.source ?? "manual" };
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_editorial_calendar (fingerprint, title, status, kind, category, cluster, priority_score, priority_band, target_date, target_time, brief, evidence, owner_id)
      values (${meta.fingerprint ?? null}, ${input.title}, 'approved', ${meta.kind ?? "editorial_idea"}, ${input.category ?? null}, ${meta.cluster ?? null}, ${meta.priorityScore ?? 0}, ${meta.priorityBand ?? "low"},
        ${input.targetDate ?? null}, ${input.targetDate ? (input.targetTime ?? null) : null}::time, ${JSON.stringify(brief)}::jsonb, ${JSON.stringify(meta.evidence ?? [])}::jsonb, ${meta.ownerId ?? null})
      on conflict (fingerprint) do nothing returning id`),
  );
  const id = rows[0]?.id ?? null;
  if (id && meta.selected) {
    await db.execute(sql`
      insert into seo_calendar_events (calendar_id, state, note, actor, detail, at)
      values (${id}, 'topic_selected', ${meta.selected.explanation}, ${meta.actor ?? meta.source ?? "manual"}, ${JSON.stringify(meta.selected)}::jsonb, now() - interval '1 millisecond')`);
  }
  if (id) {
    await db.execute(sql`
      insert into seo_calendar_events (calendar_id, state, note, actor, detail)
      values (${id}, 'calendar_created', ${input.targetDate ? `Planned for ${input.targetDate}${input.targetTime ? ` ${input.targetTime}` : ""}.` : null}, ${meta.actor ?? meta.source ?? "manual"}, ${JSON.stringify({ source: meta.source ?? "manual" })}::jsonb)`);
  }
  return id;
}

export async function createItem(input: z.output<typeof createSchema>) {
  const id = await createItemWithMeta(input);
  return id!;
}

/** Lightweight status check for items currently being written by the SEO agent (no table-wide reconcile). */
export async function getWritingStatuses(ids: string[]) {
  if (!ids.length) return [];
  const db = await getDb();
  const rows = rowsOf<Row>(
    await db.execute(sql`
      select c.id, c.status, c.post_id, p.status as post_status, left(p.body, 200) as post_head,
        sd.status as agent_status, sd.failure_reason as agent_failure,
        fr.current_step as agent_run_step, fr.started_at as agent_started_at
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      left join lateral (select d.id, d.status, d.failure_reason from seo_drafts d where d.calendar_id = c.id and d.kind = 'new_article' order by d.created_at desc limit 1) sd on true
      left join lateral (select r.current_step, r.started_at from seo_flow_runs r where sd.status = 'generating' and r.draft_id = sd.id order by r.started_at desc limit 1) fr on true
      where c.id = any(${`{${ids.join(",")}}`}::uuid[]) and c.status <> 'dropped'`),
  );
  return rows.map((r) => ({
    id: String(r.id),
    draft: draftStateOf(r),
    postId: (r.post_id as string | null) ?? null,
    agentFailure: (r.agent_failure as string | null) ?? null,
    runStep: (r.agent_run_step as string | null) ?? null,
    runStartedAt: r.agent_started_at ? new Date(String(r.agent_started_at)).toISOString() : null,
  }));
}

export type LinkablePost = { id: string; title: string; status: string; slug: string; collection: string };

/** Unlinked live posts a person can attach to a calendar item without copying a UUID. */
export async function listLinkablePosts(limit = 120): Promise<LinkablePost[]> {
  const db = await getDb();
  const rows = rowsOf<LinkablePost>(
    await db.execute(sql`
      select p.id, p.title, p.status, p.slug, p.collection from post p
      where p.deleted_at is null and p.collection = 'blog'
        and not exists (select 1 from seo_editorial_calendar c where c.post_id = p.id and c.status <> 'dropped')
      order by (p.status in ('draft', 'review', 'scheduled')) desc, p.updated_at desc limit ${limit}`),
  );
  return rows;
}

/**
 * Fill empty brief fields (intent, audience, outline, codeExamples, diagrams, internalLinks, readingTimeMinutes,
 * category/cluster) for a manual or sparse calendar item. Existing user-entered fields are never overwritten.
 */
export async function suggestBriefForItem(id: string) {
  const item = await getItem(id);
  if (!item) throw new CalendarError("Calendar item not found.", 404);
  const db = await getDb();
  const articles = await loadArticles(db);
  const theme = themeOf(`${item.title} ${item.cluster ?? ""} ${item.category ?? ""}`);
  const brief = { ...item.brief } as Record<string, unknown>;
  const queries = Array.isArray(brief.supportingQueries) ? (brief.supportingQueries as string[]).filter(Boolean) : [];
  const ml = await mlIntentFor(db, queries.length ? queries : [item.title]).catch(() => null);
  const intent = (typeof brief.intent === "string" && brief.intent.trim()) ? brief.intent.trim() : (ml?.intent ?? intentOf(item.title.toLowerCase()));
  const updates: Record<string, unknown> = {};
  if (!brief.intent) updates.intent = intent;
  if (!brief.audience) updates.audience = theme?.audience ?? "engineers looking for a practical guide on this topic";
  if (!Array.isArray(brief.outline) || !brief.outline.length) updates.outline = outlineFor(intentOf(item.title.toLowerCase()), item.title);
  if (!Array.isArray(brief.codeExamples) || !brief.codeExamples.length) updates.codeExamples = [theme?.code ?? "minimal runnable example"];
  if (!Array.isArray(brief.diagrams) || !brief.diagrams.length) updates.diagrams = theme ? [theme.diagram] : ["architecture or workflow diagram"];
  if (!brief.readingTimeMinutes) updates.readingTimeMinutes = intent === "how-to" || intent === "troubleshooting" ? 10 : 8;
  if (!Array.isArray(brief.internalLinks) || !brief.internalLinks.length) {
    const links = relatedArticles(articles, theme, queryTerms(item.title));
    if (links.length) updates.internalLinks = links;
  }
  const nextCategory = item.category ?? theme?.category ?? null;
  const nextCluster = item.cluster ?? theme?.cluster ?? null;
  await db.execute(sql`
    update seo_editorial_calendar set
      category = coalesce(category, ${nextCategory}),
      cluster = coalesce(cluster, ${nextCluster}),
      brief = brief || ${JSON.stringify(updates)}::jsonb,
      updated_at = now()
    where id = ${id} and status <> 'dropped'`);
  return { filled: Object.keys(updates), category: nextCategory, cluster: nextCluster };
}

export async function updateItem(id: string, patch: z.output<typeof patchSchema>) {
  const db = await getDb();
  const [cur] = rowsOf<Row>(await db.execute(sql`select * from seo_editorial_calendar where id = ${id}`));
  if (!cur) throw new CalendarError("Calendar item not found.", 404);
  const status = String(cur.status) as CalStatus;
  if (status === "dropped") throw new CalendarError("Calendar item not found.", 404);
  if (patch.postId) {
    const [p] = rowsOf<{ id: string }>(await db.execute(sql`select id from post where id = ${patch.postId} and deleted_at is null`));
    if (!p) throw new CalendarError("That post does not exist.", 400);
  }
  if (patch.ownerId) {
    const [u] = rowsOf<{ id: string }>(await db.execute(sql`select id from "user" where id = ${patch.ownerId} and role in ('admin', 'author')`));
    if (!u) throw new CalendarError("The owner must be an admin or author.", 400);
  }
  // D-280 (KAN-118): a person set this title, so the drafting crew keeps it (titleFixed). Once the item has its article,
  // the title is changed in the post editor and the item follows it (posts.ts), so Calendar and the post never disagree.
  const retitled = patch.title !== undefined && patch.title !== cur.title;
  if (retitled && (patch.postId ?? cur.post_id)) {
    const [p] = rowsOf<{ title: string }>(await db.execute(sql`select title from post where id = ${String(patch.postId ?? cur.post_id)} and deleted_at is null`));
    if (p && p.title !== patch.title) throw new CalendarError("This item has its article: change the title in the post editor, and the calendar follows it.", 409);
  }
  await db.execute(sql`
    update seo_editorial_calendar set
      title = coalesce(${patch.title ?? null}, title),
      category = case when ${patch.category !== undefined} then ${patch.category || null} else category end,
      cluster = case when ${patch.cluster !== undefined} then ${patch.cluster || null} else cluster end,
      brief = brief || ${JSON.stringify({ ...(patch.brief ?? {}), ...(retitled ? { titleFixed: true } : {}) })}::jsonb,
      owner_id = case when ${patch.ownerId !== undefined} then ${patch.ownerId ?? null} else owner_id end,
      post_id = case when ${patch.postId !== undefined} then ${patch.postId ?? null}::uuid else post_id end,
      updated_at = now()
    where id = ${id}`);
  await syncPublished();
  return { before: { title: cur.title, postId: cur.post_id ?? null, ownerId: cur.owner_id ?? null, category: cur.category ?? null, cluster: cur.cluster ?? null, ...(patch.brief ? { brief: cur.brief } : {}) }, after: patch };
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "draft";

/**
 * Delete an item from the calendar. It is hidden (status "dropped"), not removed, so a suggestion with the same
 * fingerprint is not added again; its post, if any, is kept (calendar-schedule.ts unschedules it first).
 */
export async function deleteItem(id: string, actorLabel = "manual") {
  const db = await getDb();
  const [row] = rowsOf<{ id: string }>(await db.execute(sql`update seo_editorial_calendar set status = 'dropped', target_date = null, target_time = null, scheduled_by = null, schedule_note = null, schedule_origin = null, updated_at = now() where id = ${id} and status <> 'dropped' returning id`));
  if (!row) throw new CalendarError("Calendar item not found.", 404);
  const { moveTo } = await import("../editorial/pipeline");
  await moveTo(id, "cancelled", { actor: actorLabel, db, note: "Deleted from the calendar." });
}

/**
 * The item's CMS draft post: an outline from the brief (the SEO agent then researches and writes it, see orchestrate.ts). Never
 * publishes. An item whose post still holds only the outline reuses that post; one with a real draft is refused.
 */
export async function createDraftFromItem(id: string, actor: Actor, now = new Date()) {
  // Phase 01 follow-up (G-PERF-1): only this item is reconciled; the worker's tick reconciles the rest.
  await reconcileCalendar(id);
  const db = await getDb();
  const [item] = rowsOf<Row>(await db.execute(sql`select c.*, p.body as post_body from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${id} and c.status <> 'dropped'`));
  if (!item) throw new CalendarError("Calendar item not found.", 404);
  if (item.status === "published") throw new CalendarError("This item is already published.", 409);
  if (item.post_id && !isOutline(item.post_body as string | null)) throw new CalendarError("This item already has a draft. Use Improve to revise it.", 409);
  if (item.post_id) {
    await db.execute(sql`update seo_editorial_calendar set status = 'drafting', updated_at = now() where id = ${id}`);
    return { postId: String(item.post_id), editorUrl: `/admin/posts/${String(item.post_id)}`, reused: true };
  }
  const brief = (item.brief as {
    outline?: string[];
    audience?: string;
    intent?: string;
    supportingQueries?: string[];
    internalLinks?: { title: string; path: string }[];
    codeExamples?: string[];
    diagrams?: string[];
    gap?: string;
    collection?: string;
    tags?: string[];
    sources?: { title: string; url: string; publisher?: string }[];
  }) ?? {};
  const body = [
    `${OUTLINE_MARKER} (${String(item.kind) === "measured" ? "measured: backed by Search Console data" : "editorial idea"}). Replace these notes before review.`,
    "",
    brief.gap ? `> Why: ${brief.gap}` : "",
    brief.audience ? `> Audience: ${brief.audience}; intent: ${brief.intent ?? "n/a"}` : "",
    brief.supportingQueries?.length ? `> Queries: ${brief.supportingQueries.join(", ")}` : "",
    "",
    ...(brief.outline ?? ["Introduction", "Main section", "Summary"]).flatMap((h) => [`## ${h}`, "", "TODO", ""]),
    brief.codeExamples?.length ? `<!-- Code examples to include: ${brief.codeExamples.join("; ")} -->` : "",
    brief.diagrams?.length ? `<!-- Diagrams: ${brief.diagrams.join("; ")} -->` : "",
    brief.internalLinks?.length ? `## Related reading\n\n${brief.internalLinks.map((l) => `- [${l.title}](${l.path})`).join("\n")}` : "",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  // D-280: never cut mid-word. A title stored before the 110-character limit is fitted at a word; the item takes the
  // fitted title too (Calendar and the post agree), the words as written stay in its brief (originalTitle) and its
  // history says so.
  const fitted = fitTitle(String(item.title));
  const title = fitted.title;
  if (fitted.shortened) {
    const note = `The title had ${String(item.title).length} characters; posts take at most 110, so it was shortened at a word to “${title}”. The full title is kept in the brief; change it in the post editor if needed.`;
    await db.execute(sql`update seo_editorial_calendar set title = ${title}, brief = brief || ${JSON.stringify({ originalTitle: String(item.title) })}::jsonb, updated_at = now() where id = ${id}`);
    await db.execute(sql`
      insert into seo_calendar_events (calendar_id, state, from_state, note, actor, detail)
      values (${id}, ${String(item.pipeline_state ?? "calendar_created")}, ${String(item.pipeline_state ?? "calendar_created")}, ${note}, ${actor.label}, ${JSON.stringify({ titleShortened: { from: String(item.title), to: title } })}::jsonb)`);
  }
  const slug = `${slugify(title)}-${now.getTime().toString(36).slice(-4)}`;
  const collection = brief.collection === "news" ? "news" : "blog";
  const tags = Array.isArray(brief.tags) ? brief.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 10) : [];
  const sources = Array.isArray(brief.sources)
    ? brief.sources
        .filter((s) => s && typeof s.url === "string" && /^https?:\/\//.test(s.url))
        .map((s) => ({ title: String(s.title || s.url).slice(0, 300), url: s.url, publisher: String(s.publisher || "").slice(0, 120) }))
    : undefined;
  const post = await createPost(
    actor,
    {
      collection,
      slug,
      title,
      description: "",
      body,
      category: (item.category as string | null) ?? "devops-sre",
      tags,
      contentType: collection === "news" ? "news" : "tutorial",
      status: "draft",
      ...(sources?.length ? { sources } : {}),
    },
    { incompleteDrafts: true },
  );
  await db.execute(sql`update seo_editorial_calendar set post_id = ${post.id}, status = 'drafting', updated_at = now() where id = ${id}`);
  return { postId: post.id, editorUrl: `/admin/posts/${post.id}` };
}

export function monthRange(month: string | undefined, now = new Date()): { from: string; to: string; month: string } {
  // The default month is the editorial one: from 00:00 to 05:30 IST on the 1st, UTC is still in the month before.
  const m = month && /^\d{4}-\d{2}$/.test(month) ? month : istToday(now).slice(0, 7);
  const from = `${m}-01`;
  const next = new Date(`${from}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { from, to: addDays(next.toISOString().slice(0, 10), -1), month: m };
}
