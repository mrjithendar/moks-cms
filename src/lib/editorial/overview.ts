import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { APPROVAL_CURRENT_SQL, type Lifecycle } from "./lifecycle";
import { FAILED_STATES, PIPELINE_STATES, type PipelineState } from "./pipeline";

/**
 * What the editorial automation did (D-155): the automation overview, the pipeline board and the topic discovery
 * history on the calendar's Pipeline and Topics views. Read-only, from the tables the pipeline already writes (calendar
 * events, topic candidates, flow runs, sync rows, media jobs); nothing is estimated.
 */
export type Overview = {
  windowDays: number;
  lastDiscovery: { at: string; status: string; topics: number | null; created: number | null } | null;
  nextDiscovery: string | null;
  lastSelection: { at: string; status: string; runId: string } | null;
  topicsDiscovered: number;
  /** D-178: topics validate_calendar_topic_flow found valid in the window. */
  topicsValidated: number;
  /** Topics schedule_topic_flow scheduled (gave a calendar date) in the window. */
  topicsSelected: number;
  topicsRejected: number;
  /** Routed by validation (D-161, D-178): an existing article should be updated instead. */
  topicsRouted: number;
  articlesGenerated: number;
  imagesGenerated: number;
  articlesScheduled: number;
  articlesPublished: number;
  failedJobs: number;
  itemsNeedingAttention: number;
  /** D-192: research failures by cause over the last RESEARCH_FAILURE_DAYS days (the source rule of D-191, the output limit). */
  researchFailures: ResearchFailures;
  /** D-192: items stuck past the owner's threshold now; null while the threshold is not set. */
  stuckItems: number | null;
};

export type ResearchCause = "insufficient" | "truncated" | "other";
export type ResearchFailures = Record<ResearchCause, number> & { days: number };
/** The research failure counts always cover the last week, whichever window the overview shows. */
export const RESEARCH_FAILURE_DAYS = 7;

/**
 * Why a research failed, from the note the item got (seo_calendar_events): cut off at the researcher's output limit
 * ("researcher truncated"), too few independent sources ("Research insufficient: N independent source(s)…", which the
 * official-sources rule of D-191 can raise), or anything else.
 */
export function researchFailureCause(note: string | null): ResearchCause {
  const n = note ?? "";
  if (/researcher truncated|output cut off at max_tokens/i.test(n)) return "truncated";
  if (/^Research insufficient:/.test(n) && /independent source/i.test(n)) return "insufficient";
  return "other";
}

/** Research failures by cause since `since`: moves to research_failed, and writing failures that were a truncated research. */
export async function researchFailureCounts(db: Db, since: string): Promise<Record<ResearchCause, number>> {
  const notes = rowsOf<{ note: string | null }>(
    await db.execute(sql`
      select note from seo_calendar_events where at >= ${since}
        and (state = 'research_failed' or (state = 'generation_failed' and note ilike '%researcher truncated%'))`),
  );
  const out: Record<ResearchCause, number> = { insufficient: 0, truncated: 0, other: 0 };
  for (const { note } of notes) out[researchFailureCause(note)]++;
  return out;
}

const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
const n = (v: unknown) => Number(v ?? 0);

export async function automationOverview(windowDays: number, now = new Date(), db?: Db): Promise<Overview> {
  db ??= await getDb();
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const [lastDiscovery] = rowsOf<{ started_at: string; status: string; detail: { topics?: number; created?: number } | null }>(
    await db.execute(sql`select started_at, status, detail from seo_sync_jobs where job_type = 'editorial_discovery' order by started_at desc limit 1`),
  );
  const [lastSelection] = rowsOf<{ started_at: string; status: string; run_id: string }>(
    await db.execute(sql`select started_at, status, run_id from seo_flow_runs where flow_name = 'schedule_topic_flow' order by started_at desc nulls last limit 1`),
  ).map((r) => r);
  let nextDiscovery: string | null = null;
  try {
    const { listSchedules } = await import("../crewai/schedules");
    const mine = (await listSchedules()).filter((s) => (s.flow === "find_content_topics_flow" || (s.flow === "custom_flow" && JSON.stringify(s.inputs ?? {}).includes("discovery"))) && s.enabled && s.nextAt);
    nextDiscovery = mine.map((s) => s.nextAt!).sort()[0] ?? null;
  } catch {
    nextDiscovery = null; // schedules live in the agent's tables: absent without the SEO agent
  }
  const [t] = rowsOf<{ discovered: number; validated: number; selected: number; rejected: number; routed: number }>(
    await db.execute(sql`
      select count(*) filter (where first_seen_at >= ${since})::int as discovered,
        count(*) filter (where validation_status = 'valid' and validated_at >= ${since})::int as validated,
        count(*) filter (where status = 'scheduled' and decided_at >= ${since})::int as selected,
        count(*) filter (where status = 'rejected' and decided_at >= ${since})::int as rejected,
        count(*) filter (where status = 'routed' and decided_at >= ${since})::int as routed
      from seo_topic_candidates`),
  );
  const [e] = rowsOf<{ drafted: number; images: number; scheduled: number; published: number }>(
    await db.execute(sql`
      select count(*) filter (where state = 'article_drafted')::int as drafted, count(*) filter (where state = 'images_generated')::int as images,
        count(*) filter (where state = 'scheduled')::int as scheduled, count(*) filter (where state = 'published')::int as published
      from seo_calendar_events where at >= ${since}`),
  );
  const [f] = rowsOf<{ runs: number; media: number }>(
    await db.execute(sql`
      select (select count(*)::int from seo_flow_runs where status in ('failed', 'timed_out') and started_at >= ${since} and flow_name in ('find_content_topics_flow', 'validate_calendar_topic_flow', 'schedule_topic_flow', 'content_research_agent_flow', 'draft_topic_flow', 'add_images_to_draft_flow', 'new_article_flow', 'image_generation_flow')) as runs,
        (select count(*)::int from media_generation_job where status = 'failed' and created_at >= ${since} and (post_id in (select post_id from seo_editorial_calendar where post_id is not null) or kind = 'infographic')) as media`),
  ).map((r) => r);
  const [a] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar where status <> 'dropped' and pipeline_state = any(${`{${[...FAILED_STATES].join(",")}}`}::text[])`));
  const research = await researchFailureCounts(db, new Date(now.getTime() - RESEARCH_FAILURE_DAYS * 86_400_000).toISOString());
  const { getStuckSettings, stuckItems } = await import("./stuck-alerts");
  const stuckSettings = await getStuckSettings(db);
  const stuck = stuckSettings.afterHours === null ? null : (await stuckItems(stuckSettings, now, db, 500)).length;
  return {
    windowDays,
    lastDiscovery: lastDiscovery ? { at: iso(lastDiscovery.started_at)!, status: lastDiscovery.status, topics: lastDiscovery.detail?.topics ?? null, created: lastDiscovery.detail?.created ?? null } : null,
    nextDiscovery,
    lastSelection: lastSelection?.started_at ? { at: iso(lastSelection.started_at)!, status: lastSelection.status, runId: lastSelection.run_id } : null,
    topicsDiscovered: n(t?.discovered),
    topicsValidated: n(t?.validated),
    topicsSelected: n(t?.selected),
    topicsRejected: n(t?.rejected),
    topicsRouted: n(t?.routed),
    articlesGenerated: n(e?.drafted),
    imagesGenerated: n(e?.images),
    articlesScheduled: n(e?.scheduled),
    articlesPublished: n(e?.published),
    failedJobs: n(f?.runs) + n(f?.media),
    itemsNeedingAttention: n(a?.n),
    researchFailures: { ...research, days: RESEARCH_FAILURE_DAYS },
    stuckItems: stuck,
  };
}

export type PipelineRow = {
  id: string;
  title: string;
  state: PipelineState;
  note: string | null;
  stateAt: string;
  postId: string | null;
  postStatus: string | null;
  publishAt: string | null;
  scheduleOrigin: string | null;
  cover: boolean;
  images: { inserted: number; failed: number; pending: number };
  runId: string | null;
  runStatus: string | null;
  draftStatus: string | null;
  source: string | null;
  score: number | null;
  events: { state: string; at: string; note: string | null; actor: string }[];
  /** The five lifecycle fields as stored (D-181), and whether a person's approval covers the post as it is now. */
  lifecycle: Lifecycle;
  approvalCurrent: boolean;
};

/** Every open item (and the last published ones) with its state, images, latest run and recent history. */
export async function pipelineRows(db?: Db, only?: { id: string }): Promise<PipelineRow[]> {
  db ??= await getDb();
  // One item (its row details on the Calendar, D-313): whatever its state or age.
  const where = only ? sql`c.id = ${only.id}` : sql`c.status <> 'dropped' and (c.pipeline_state <> 'published' or c.pipeline_at > now() - interval '14 days')`;
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select c.id, c.title, c.pipeline_state, c.pipeline_note, c.pipeline_at, c.post_id, c.schedule_origin, c.brief, c.priority_score,
        p.status as post_status, p.published_at as post_published_at, (p.featured_image is not null) as cover,
        d.status as draft_status, fr.run_id, fr.status as run_status,
        c.topic_state, c.validation_state, c.draft_state, c.asset_state, c.publication_state, (${sql.raw(APPROVAL_CURRENT_SQL)}) as approval_current
      from seo_editorial_calendar c
      left join post p on p.id = c.post_id and p.deleted_at is null
      left join lateral (select id, status from seo_drafts where calendar_id = c.id and kind = 'new_article' order by created_at desc limit 1) d on true
      left join lateral (select run_id, status from seo_flow_runs where draft_id = d.id order by started_at desc nulls last limit 1) fr on true
      where ${where}
      order by c.pipeline_at desc limit 300`),
  );
  const ids = rows.map((r) => String(r.id));
  const events = ids.length
    ? rowsOf<{ calendar_id: string; state: string; at: string; note: string | null; actor: string }>(
        await db.execute(sql`
          select calendar_id, state, at, note, actor from (
            select e.*, row_number() over (partition by calendar_id order by at desc, id desc) as rn from seo_calendar_events e where calendar_id = any(${`{${ids.join(",")}}`}::uuid[])
          ) x where rn <= 6 order by at desc`),
      )
    : [];
  const byItem = new Map<string, PipelineRow["events"]>();
  for (const ev of events) byItem.set(ev.calendar_id, [...(byItem.get(ev.calendar_id) ?? []), { state: ev.state, at: iso(ev.at)!, note: ev.note, actor: ev.actor }]);
  return rows.map((r) => {
    const brief = (r.brief ?? {}) as { images?: { status: string }[]; source?: string; topic?: { score?: number | null } };
    const imgs = Array.isArray(brief.images) ? brief.images : [];
    const state = (PIPELINE_STATES as readonly string[]).includes(String(r.pipeline_state)) ? (r.pipeline_state as PipelineState) : "calendar_created";
    return {
      id: String(r.id),
      title: String(r.title),
      state,
      note: (r.pipeline_note as string | null) ?? null,
      stateAt: iso(r.pipeline_at)!,
      postId: (r.post_id as string | null) ?? null,
      postStatus: (r.post_status as string | null) ?? null,
      publishAt: r.post_status === "scheduled" || r.post_status === "published" ? iso(r.post_published_at) : null,
      scheduleOrigin: (r.schedule_origin as string | null) ?? null,
      cover: Boolean(r.cover),
      images: { inserted: imgs.filter((i) => i.status === "inserted").length, failed: imgs.filter((i) => i.status === "failed").length, pending: imgs.filter((i) => i.status === "requested").length },
      runId: (r.run_id as string | null) ?? null,
      runStatus: (r.run_status as string | null) ?? null,
      draftStatus: (r.draft_status as string | null) ?? null,
      source: brief.source ?? null,
      score: typeof brief.topic?.score === "number" ? brief.topic.score : null,
      events: byItem.get(String(r.id)) ?? [],
      lifecycle: { topic: r.topic_state, validation: r.validation_state, draft: r.draft_state, asset: r.asset_state, publication: r.publication_state } as Lifecycle,
      approvalCurrent: Boolean(r.approval_current),
    };
  });
}

export type DiscoveryRun = { at: string; status: string; trigger: string; topics: number | null; created: number | null; updated: number | null; error: string | null; runId: string | null; counts: Record<string, number>; notes: Record<string, string> };

/** The last discovery runs (seo_sync_jobs rows the flow writes on finish). */
export async function discoveryRuns(limit = 30, db?: Db): Promise<DiscoveryRun[]> {
  db ??= await getDb();
  return rowsOf<{ started_at: string; status: string; trigger: string; error: string | null; correlation_id: string | null; detail: { topics?: number; created?: number; updated?: number; counts?: Record<string, number>; notes?: Record<string, string> } | null }>(
    await db.execute(sql`select started_at, status, trigger, error, correlation_id, detail from seo_sync_jobs where job_type = 'editorial_discovery' order by started_at desc limit ${limit}`),
  ).map((r) => ({ at: iso(r.started_at)!, status: r.status, trigger: r.trigger, topics: r.detail?.topics ?? null, created: r.detail?.created ?? null, updated: r.detail?.updated ?? null, error: r.error, runId: r.correlation_id, counts: r.detail?.counts ?? {}, notes: r.detail?.notes ?? {} }));
}
