import { withSpan } from "../trace";
import type { FlowName } from "../seo-agent/client";
import { enqueueSeoJob, type JobType } from "./jobs";

/**
 * SEO jobs on CrewAI (D-170). While the SEO agent is on (orchestrator() = crewai) every SEO job runs as a CrewAI flow
 * run: the flow (seo-agent/app/flows/jobs.py) asks the web app to run the job (POST /internal/seo-agent/jobs/run), the
 * job does what it always did (lease, seo_sync_jobs row, metrics), and the run gets the job's log lines, its result and
 * one trace from whoever started it to the last write. Only without the agent (legacy mode) does the web worker's queue
 * run them, as before.
 *
 * Who starts a run: the in-process scheduler (seoTick) for each due slot of the owner's schedules in SEO settings, with
 * the slot as idempotency key, so a slot is one run however often the tick asks; a person (Run now buttons); the agent
 * itself (callbacks). The job types the built-in flow schedules own (FLOW_OWNED_JOBS: seo_flow_schedules, migration
 * 0037) keep those schedules.
 *
 * No model is called by these flows. A job that calls a model itself (ai_visibility, the optional enrichment of
 * recommendations) still does so in the web app, as before.
 */
export const JOB_FLOWS = {
  gsc_sync: "gsc_sync_flow",
  ga4_sync: "ga4_sync_flow",
  technical_scan: "tech_audit_flow",
  recommendations: "recommendations_flow",
  keywords_refresh: "keywords_refresh_flow",
  outcomes: "outcomes_flow",
  retention: "retention_flow",
  drafts_digest: "drafts_digest_flow",
  auto_links: "auto_links_flow",
  link_check: "link_check_flow",
  dataforseo_keywords: "dataforseo_keywords_flow",
  serp_ranks: "serp_ranks_flow",
  backlinks: "backlinks_flow",
  ai_visibility: "ai_visibility_flow",
  x_topic_counts: "x_topic_spikes_flow",
  content_maintenance: "content_maintenance_flow",
} as const satisfies Partial<Record<JobType, FlowName>>;

export type FlowJobType = keyof typeof JOB_FLOWS;

/** Job types POST /jobs/run accepts: every one a flow wraps, except X topic spikes (its flow checks topic by topic). */
export const RUNNABLE_BY_FLOW = (Object.keys(JOB_FLOWS) as FlowJobType[]).filter((t) => t !== "x_topic_counts");

export const flowOfJob = (type: JobType): FlowName | null => (type in JOB_FLOWS ? JOB_FLOWS[type as FlowJobType] : null);

export type StartedJob = {
  /** A new run (crewai) or a new queue row (legacy). False: an identical one exists already, or it did not start. */
  queued: boolean;
  via: "crewai" | "worker";
  flow?: FlowName;
  runId?: string;
  existing?: boolean;
  /** The run's page in the CrewAI console. */
  href?: string;
  /** Why the flow did not start (the agent's own message). */
  error?: string;
};

type StartDeps = { env?: Record<string, string | undefined> };

/**
 * Start one SEO job now: a flow run in crewai mode, the worker queue otherwise. Never throws for an unreachable agent:
 * `error` says why, and nothing runs outside CrewAI instead (a scheduled slot is asked for again on the next tick).
 * `dedupeKey` (legacy queue) and `idempotencyKey` (the agent: the same key returns the same run, finished or not).
 */
export async function startSeoJob(
  job: { type: JobType; trigger: "manual" | "schedule"; slot?: string; actor?: string },
  opts: { dedupeKey?: string; idempotencyKey?: string } = {},
  deps: StartDeps = {},
): Promise<StartedJob> {
  const env = deps.env ?? process.env;
  const { orchestrator } = await import("../seo-agent/endpoint");
  const flow = flowOfJob(job.type);
  if (!flow || (await orchestrator({ env })) !== "crewai") {
    return { queued: await enqueueSeoJob({ type: job.type, trigger: job.trigger, slot: job.slot, actor: job.actor }, opts.dedupeKey), via: "worker" };
  }
  const { kickoff, AgentError } = await import("../seo-agent/client");
  // A span of its own, so the run (in its own pod) continues this trace: the kickoff carries its traceparent.
  return withSpan(`seo.job.start ${job.type}`, { "seo.job.type": job.type, "seo.job.trigger": job.trigger, "crewai.flow": flow }, async (span) => {
    try {
      const r = await kickoff(flow, job.slot ? { slot: job.slot } : {}, { triggeredBy: job.trigger === "schedule" ? "cron" : "manual", actor: job.actor ?? (job.trigger === "schedule" ? "schedule" : undefined), idempotencyKey: opts.idempotencyKey }, { env });
      span.setAttribute("crewai.run_id", r.run_id);
      return { queued: !r.existing, via: "crewai", flow, runId: r.run_id, existing: r.existing, href: `/admin/crewai/runs/${r.run_id}` };
    } catch (e) {
      if (!(e instanceof AgentError)) throw e;
      span.setAttribute("error.type", "agent_unavailable");
      return { queued: false, via: "crewai", flow, error: e.message };
    }
  });
}
