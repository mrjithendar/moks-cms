import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { runDueJobs, type JobHandler, type JobOutcome } from "./jobs";
import { captureLogs, log } from "./log";
import type { FlowName } from "./seo-agent/client";
import { withSpan } from "./trace";

/**
 * Queued jobs on CrewAI (D-171). While the SEO agent is on, every kind of queued work below runs inside a CrewAI flow
 * run instead of the web worker's loop: the worker tick starts the kind's flow when a job of that kind is due (one
 * run per kind at a time), and the flow (seo-agent/app/flows/queue.py) asks for the next job again and again
 * (POST /internal/seo-agent/queue/<kind>/next) until the queue of that kind is empty. Each call runs one job here,
 * exactly as the worker would (runDueJobs: claim, attempt count, lock renewal, retry with backoff, failure), and
 * returns its outcome and the lines it logged, which the flow writes into its run log. A burst (ten posts saved at
 * once) is one run, not ten.
 *
 * The job's span continues (or, inside the run's trace, links to) the trace of whoever queued it (job.traceparent).
 * Without the agent (legacy mode) the worker runs them all, as before. Not here: site backups (backup_flow already
 * follows them, D-108; restores and verifications stay admin actions), image and video generation (their flows, D-112),
 * and the kinds only legacy mode queues (seo_draft, seo_verify, indexnow).
 */
export const QUEUE_FLOWS = {
  seo: "seo_backfill_flow",
  seo_submit: "search_submission_flow",
  report: "report_data_flow",
  report_email: "report_email_flow",
  rag_sync: "rag_sync_flow",
  media_alt_text: "alt_text_flow",
  content_export: "content_export_flow",
} as const satisfies Record<string, FlowName>;

export type QueueKind = keyof typeof QUEUE_FLOWS;
export const QUEUE_KINDS = Object.keys(QUEUE_FLOWS) as QueueKind[];
export const isQueueKind = (kind: string): kind is QueueKind => Object.hasOwn(QUEUE_FLOWS, kind);

/** Every queue handler: the web worker's loops use them in legacy mode, the flows' callback in crewai mode. */
export async function queueHandlers(): Promise<Record<string, JobHandler>> {
  const { indexNowHandler } = await import("./indexnow");
  const { seoJobHandler, draftJobHandler, verifyJobHandler, submissionJobHandler } = await import("./seo-intel/handlers");
  // Reports (D-102): building a report and sending its emails run here, never in a request.
  const { reportJobHandler } = await import("./reports/service");
  const { reportEmailHandler } = await import("./reports/email");
  // Hybrid RAG (moks-rag, D-104): published posts indexed in, and unpublished ones removed from, cms_content.
  const { RAG_JOB_KIND, ragSyncHandler } = await import("./rag/sync");
  // AI alt text for the media library (D-132): a bulk run, one batch of images per job.
  const { ALT_JOB_KIND, altTextJobHandler } = await import("./media-gen/alt-text");
  // Content exports with media files (D-138).
  const { EXPORT_JOB, contentExportJobHandler } = await import("./content-export/jobs");
  // A new post's newsletter campaign and browser notification (D-187). Always run by the web worker.
  const { ANNOUNCE_JOB, announceJobHandler } = await import("./follow/announce");
  // Distribution of an approved article to its channels (KAN-224, D-429). Always run by the web worker; the real
  // adapters stay off unless DISTRIBUTION_LIVE_ADAPTERS and the channel's credentials are set.
  const { DISTRIBUTION_JOB, distributionJobHandler } = await import("./distribution/store");
  return {
    indexnow: indexNowHandler,
    seo: seoJobHandler,
    seo_draft: draftJobHandler,
    seo_verify: verifyJobHandler,
    seo_submit: submissionJobHandler,
    report: reportJobHandler,
    report_email: reportEmailHandler,
    [RAG_JOB_KIND]: ragSyncHandler(),
    [ALT_JOB_KIND]: altTextJobHandler(),
    [EXPORT_JOB]: contentExportJobHandler,
    [ANNOUNCE_JOB]: announceJobHandler,
    [DISTRIBUTION_JOB]: distributionJobHandler,
  };
}

/** Whether queued jobs go to their flows: the SEO agent is on (orchestrator() = crewai, as for the SEO jobs, D-170). */
export async function queueOnCrewai(env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const { orchestrator } = await import("./seo-agent/endpoint");
  return (await orchestrator({ env })) === "crewai";
}

export type QueueStart = { kind: QueueKind; flow: FlowName; due: number; runId?: string; existing?: boolean; active?: boolean; error?: string };

const warned = globalThis as unknown as { __queueFlowWarnedAt?: Record<string, number> };
const WARN_EVERY_MS = 10 * 60_000;

/**
 * The worker tick in crewai mode: for each kind with a due job and no run of its flow queued or running, start the
 * flow. A run that is going takes the new jobs itself (it drains until the kind is empty), so nothing is started for
 * it. When the agent refuses or does not answer, the jobs stay queued and the next tick tries again; the warning is
 * logged at most every 10 minutes per kind.
 */
export async function startQueueFlows(now = new Date(), deps: { env?: Record<string, string | undefined> } = {}): Promise<QueueStart[]> {
  const db = await getDb();
  const due = rowsOf<{ kind: string; n: number }>(
    await db.execute(sql`
      select kind, count(*)::int as n from job
      where status = 'queued' and run_at <= ${now.toISOString()} and kind in (select jsonb_array_elements_text(${JSON.stringify(QUEUE_KINDS)}::jsonb))
      group by kind order by kind`),
  ).filter((r) => isQueueKind(r.kind));
  if (!due.length) return [];
  const flows = due.map((r) => QUEUE_FLOWS[r.kind as QueueKind]);
  const active = new Set(
    rowsOf<{ flow_name: string }>(
      await db.execute(sql`select distinct flow_name from seo_flow_runs where status in ('queued', 'running', 'retrying') and flow_name in (select jsonb_array_elements_text(${JSON.stringify(flows)}::jsonb))`),
    ).map((r) => r.flow_name),
  );
  const { kickoff, AgentError } = await import("./seo-agent/client");
  const out: QueueStart[] = [];
  for (const { kind: k, n } of due) {
    const kind = k as QueueKind;
    const flow = QUEUE_FLOWS[kind];
    if (active.has(flow)) {
      out.push({ kind, flow, due: Number(n), active: true });
      continue;
    }
    // A span of its own: the run (in its own pod) continues this trace, and each job it runs links to the trace that queued it.
    const r = await withSpan(`queue.flow.start ${kind}`, { "job.kind": kind, "crewai.flow": flow, "job.due": Number(n) }, async (span): Promise<QueueStart> => {
      try {
        const started = await kickoff(flow, {}, { triggeredBy: "cron", actor: "job queue" }, { env: deps.env });
        span.setAttribute("crewai.run_id", started.run_id);
        return { kind, flow, due: Number(n), runId: started.run_id, existing: started.existing };
      } catch (e) {
        if (!(e instanceof AgentError)) throw e;
        span.setAttribute("error.type", "agent_unavailable");
        return { kind, flow, due: Number(n), error: e.message };
      }
    });
    if (r.error) {
      const last = (warned.__queueFlowWarnedAt ??= {});
      if (now.getTime() - (last[kind] ?? 0) >= WARN_EVERY_MS) {
        last[kind] = now.getTime();
        log.warn("queued jobs wait: their CrewAI flow did not start", { event: "queue_flow_start_failed", operation: kind, flow, due: r.due, errorCode: "agent_unavailable", reason: r.error });
      }
    }
    out.push(r);
  }
  return out;
}

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /internal/seo-agent/queue/<kind>/next — the flow's step: run the next due job of this kind now (runDueJobs with
 * a limit of one, so claiming, attempts, lock renewal, retries and failures are the worker's), and answer with what
 * happened, the lines the job logged (`lines`, at most 200; `droppedLines`) and how many of the kind still wait.
 * `{empty: true}` when none is due, or while a site restore runs (every queue waits then, as the worker's loops do).
 * `runId` (header X-Flow-Run-Id) is kept on the job row (job.flow_run_id) and on the job's span.
 */
export async function runNextQueueJob(kind: string, runId?: string) {
  if (!isQueueKind(kind)) {
    const { CallbackError } = await import("./seo-agent/callbacks");
    throw new CallbackError(`No flow runs queued ${kind.slice(0, 40)} jobs.`, 404, "not_found");
  }
  const { restoreInProgress } = await import("./backup/service");
  if (await restoreInProgress().catch(() => false)) return { empty: true, reason: "A site restore is running; queued jobs wait until it has finished.", lines: [], droppedLines: 0 };
  const handler = (await queueHandlers())[kind];
  const flowRunId = runId && RUN_ID.test(runId) ? runId.toLowerCase() : undefined;
  let job: JobOutcome | undefined;
  const { lines, dropped } = await captureLogs(() => runDueJobs({ [kind]: handler! }, new Date(), 1, { kinds: [kind], flowRunId, onJob: (o) => (job = o) }));
  if (!job) return { empty: true, lines, droppedLines: dropped };
  const db = await getDb();
  const [left] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from job where kind = ${kind} and status = 'queued' and run_at <= now()`));
  return { empty: false, ...(job as JobOutcome), waiting: Number(left?.n ?? 0), lines, droppedLines: dropped };
}
