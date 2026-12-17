import "server-only";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { RUN_COLS, toRun, type RunRow } from "@/lib/crewai/runs";
import { listSchedules, type Schedule } from "@/lib/crewai/schedules";
import { workflowDefinitions, type AgentWorkflow } from "@/lib/seo-agent/client";

/**
 * The ten editorial workflows on one page (AI & automation → Flows → Editorial workflows; D-183, D-312, D-317): each one's latest run, when it runs
 * next, what started it, how long it took, its error, its attempts and its recent history, with Run, Retry, Cancel and
 * details. The runs are seo_flow_runs rows (the one execution record, D-176); a workflow's definition (triggers, retry
 * policy, time limit) comes from the agent's GET /workflows; its next run from seo_flow_schedules.
 *
 * The list is fixed here because it is the editorial plan's (plans/editorial-crewai-2026-12-06): a workflow the
 * running agent does not define yet shows as "not on this agent", never as an error.
 */

export type WorkflowStage = "Topics" | "Research and drafting" | "Quality" | "Publication" | "Performance";

export type EditorialWorkflow = { name: string; label: string; stage: WorkflowStage; description: string; startHint: string | null };

const W = (name: string, label: string, stage: WorkflowStage, description: string, startHint: string | null = null): EditorialWorkflow => ({ name, label, stage, description, startHint });

export const EDITORIAL_WORKFLOWS: readonly EditorialWorkflow[] = [
  W("find_content_topics_flow", "Find content topics", "Topics", "Discovers topic candidates from the configured sources and validates them in the same run; invalid ones go to the Invalid topics list."),
  W("validate_calendar_topic_flow", "Validate topic", "Topics", "Checks a topic's premise against the site, the repositories and official documentation, and improves its title and description."),
  W("schedule_topic_flow", "Schedule topic", "Topics", "Puts a validated topic on the editorial calendar at the next free slot."),
  W("content_research_agent_flow", "Research", "Research and drafting", "The Researcher collects verified facts, sources and related articles for a calendar item."),
  W("draft_topic_flow", "Draft", "Research and drafting", "The Writer drafts the article from the research brief.", "Starts from a calendar item once its research is complete."),
  W("add_images_to_draft_flow", "Add images", "Research and drafting", "Plans, generates and places the draft's images with their alt text and captions."),
  W("visual_auditor_flow", "Visual audit", "Quality", "The Visual Auditor checks every image and diagram of a draft against the article."),
  W("publish_flow", "Publish", "Publication", "Publishes an approved calendar item, verifies it live and records the published URL.", "Starts only from an approval (Editorial → Pipeline → the item → Approve)."),
  W("seo_strategist_flow", "SEO strategy", "Performance", "The SEO Strategist reads Search Console and the keyword data and writes opportunities and recommendations."),
  W("content_performance_audit_flow", "Content performance audit", "Performance", "The Performance Analyst finds decaying, underperforming and refresh-worthy articles."),
];

export const WORKFLOW_NAMES: readonly string[] = EDITORIAL_WORKFLOWS.map((w) => w.name);

export type WorkflowStats = { runs7d: number; succeeded7d: number; failed7d: number; retried7d: number; cost7d: number; medianMs: number | null };

export type WorkflowCard = EditorialWorkflow & {
  /** The agent's definition; null when the agent is unreachable or does not define this workflow. */
  definition: AgentWorkflow | null;
  /** The agent answered and does not define it: deployed later than this page. */
  missing: boolean;
  last: (RunRow & { attempt: number; maxAttempts: number; errorType: string | null; nextAttemptAt: string | null; durationMs: number | null }) | null;
  /** The latest run that failed or timed out (its error), when the latest run is not that one. */
  lastFailure: RunRow | null;
  recent: string[];
  stats: WorkflowStats;
  schedules: Pick<Schedule, "id" | "name" | "cron" | "timezone" | "enabled" | "nextAt">[];
  nextAt: string | null;
  /** Why the console does not start it with Run (null: it can). */
  blocked: string | null;
};

export type WorkflowBoard = { cards: WorkflowCard[]; agent: { reachable: boolean; error: string | null } };

const n = (v: unknown): number | null => (v == null ? null : Number(v));
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : []);

function why(w: EditorialWorkflow, def: AgentWorkflow | null, missing: boolean): string | null {
  if (missing) return "This workflow is not on the running SEO agent yet.";
  if (w.name === "publish_flow") return w.startHint;
  if (def && !def.triggers.manual) return def.triggers.approval ? "Starts only from an approval." : "Starts only from its trigger.";
  return null;
}

/** Every editorial workflow with its latest run, failures, schedule and the agent's definition. Never throws for the agent. */
export async function workflowBoard(now: Date = new Date(), db?: Db, defs: () => Promise<{ items: AgentWorkflow[] }> = workflowDefinitions): Promise<WorkflowBoard> {
  const d = db ?? (await getDb());
  const names = sql.join(WORKFLOW_NAMES.map((x) => sql`${x}`), sql`, `);
  const since = sql`${now.toISOString()}::timestamptz - interval '7 days'`;
  const [latest, failures, stats, schedules, agent] = await Promise.all([
    d
      .execute(
        sql`select distinct on (r.flow_name) ${RUN_COLS}, r.attempt, r.max_attempts, r.error_type, r.next_attempt_at,
          extract(epoch from (r.finished_at - r.started_at)) * 1000 as duration_ms,
          (select array_agg(x.status order by x.started_at desc) from (select status, started_at from seo_flow_runs y where y.flow_name = r.flow_name order by started_at desc limit 10) x) as recent
        from seo_flow_runs r where r.flow_name in (${names}) order by r.flow_name, r.started_at desc, r.run_id desc`,
      )
      .then((x) => rowsOf<Record<string, unknown>>(x)),
    d
      .execute(sql`select distinct on (r.flow_name) ${RUN_COLS} from seo_flow_runs r where r.flow_name in (${names}) and r.status in ('failed', 'timed_out') order by r.flow_name, r.started_at desc`)
      .then((x) => rowsOf<Record<string, unknown>>(x)),
    d
      .execute(
        sql`select flow_name, count(*)::int as runs, count(*) filter (where status = 'succeeded')::int as succeeded, count(*) filter (where status in ('failed', 'timed_out'))::int as failed,
          count(*) filter (where attempt > 1 or trigger_run_id is not null)::int as retried, coalesce(sum(cost_usd), 0)::float8 as cost,
          percentile_cont(0.5) within group (order by extract(epoch from (finished_at - started_at)) * 1000) filter (where status = 'succeeded') as median_ms
        from seo_flow_runs where flow_name in (${names}) and started_at > ${since} group by flow_name`,
      )
      .then((x) => rowsOf<Record<string, unknown>>(x)),
    listSchedules(d, now).catch(() => [] as Schedule[]),
    defs().then(
      (r) => ({ items: r.items, error: null as string | null }),
      (e: unknown) => ({ items: null as AgentWorkflow[] | null, error: e instanceof Error ? e.message : "The SEO agent did not answer." }),
    ),
  ]);
  const byLatest = new Map(latest.map((r) => [String(r.flow_name), r]));
  const byFailure = new Map(failures.map((r) => [String(r.flow_name), r]));
  const byStats = new Map(stats.map((r) => [String(r.flow_name), r]));
  const byDef = new Map((agent.items ?? []).map((w) => [w.name, w]));
  const cards = EDITORIAL_WORKFLOWS.map((w): WorkflowCard => {
    const r = byLatest.get(w.name);
    const f = byFailure.get(w.name);
    const s = byStats.get(w.name);
    const def = byDef.get(w.name) ?? null;
    const missing = agent.items != null && def == null;
    const own = schedules.filter((x) => x.flow === w.name).map(({ id, name, cron, timezone, enabled, nextAt }) => ({ id, name, cron, timezone, enabled, nextAt }));
    const next = own.map((x) => x.nextAt).filter((x): x is string => Boolean(x)).sort()[0] ?? null;
    const last = r
      ? { ...toRun(r), attempt: Number(r.attempt ?? 1), maxAttempts: Number(r.max_attempts ?? 1), errorType: r.error_type ? String(r.error_type) : null, nextAttemptAt: r.next_attempt_at ? new Date(String(r.next_attempt_at)).toISOString() : null, durationMs: n(r.duration_ms) }
      : null;
    const failure = f ? toRun(f) : null;
    return {
      ...w,
      definition: def,
      missing,
      last,
      lastFailure: failure && failure.runId !== last?.runId ? failure : null,
      recent: arr(r?.recent),
      stats: { runs7d: Number(s?.runs ?? 0), succeeded7d: Number(s?.succeeded ?? 0), failed7d: Number(s?.failed ?? 0), retried7d: Number(s?.retried ?? 0), cost7d: Number(s?.cost ?? 0), medianMs: n(s?.median_ms) },
      schedules: own,
      nextAt: next,
      blocked: why(w, def, missing),
    };
  });
  return { cards, agent: { reachable: agent.items != null, error: agent.error } };
}

/** How a run was started, for people (seo_flow_runs.triggered_by). */
export const TRIGGER_TEXT: Record<string, string> = { manual: "a person", cron: "its schedule", flow: "another workflow", event: "an event", approval: "an approval", mcp: "the admin MCP" };

export function describeEvents(def: AgentWorkflow | null): string | null {
  const ev = def?.triggers.events ?? [];
  if (!ev.length) return null;
  return ev.map((e) => `after ${String(e.on).replace(/_flow$/, "").replace(/_/g, " ")}${e.status ? ` (${Array.isArray(e.status) ? e.status.join(", ") : e.status})` : ""}`).join("; ");
}
