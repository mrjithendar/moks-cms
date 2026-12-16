import { draining, track } from "./drain";
import { runDueJobs } from "./jobs";
import { log } from "./log";
import { publishDuePosts } from "./posts";

/**
 * Background worker in every replica (started from instrumentation.ts), as two loops that tick every 30 s:
 * - publishing: scheduled posts whose time has come go live. On its own loop, so a long job (a crawl, a report, a
 *   model call) can never hold a scheduled post back;
 * - jobs: the job queue (IndexNow, SEO jobs, Hybrid RAG sync, media alt text runs), the practice sweeps, the editorial
 *   pipeline (D-148), scheduled SEO drafts and the daily clean-up. While the SEO agent is on, the queue kinds that have
 *   a CrewAI flow (queue-flows.ts, D-171) are not run here: this tick starts their flows, which run them;
 * - media generation (every 10 s, D-112): image and video jobs (dispatch, restart, the direct runner);
 * - backups (every 15 s, D-108): the built-in backup schedule and the backup jobs (backups, verifications, restores),
 *   one at a time, on their own loop so a backup of many minutes never holds the other jobs back. While a restore
 *   runs, the other loops wait;
 * - content exports with media files (every 15 s, D-138): one at a time, on their own loop for the same reason, and
 *   the deletion of expired export archives.
 * Restart-safe (state lives in Postgres) and safe with several replicas (conditional updates, SKIP LOCKED). Missed
 * ticks during downtime are caught up on the next tick, so a post scheduled while the site was down goes live as
 * soon as it is back.
 */
export async function publishTick(now = new Date()) {
  if (await restoring()) return;
  const published = await publishDuePosts(now);
  if (published.length) log.info("scheduled posts published", { count: published.length, ids: published });
}

/** A site restore is running (lib/backup/service.ts): publishing and the other jobs wait until it has finished. */
async function restoring(): Promise<boolean> {
  const { restoreInProgress } = await import("./backup/service");
  return restoreInProgress().catch(() => false);
}

export async function workerTick(now = new Date()) {
  if (await restoring()) return;
  const { QUEUE_KINDS, queueHandlers, queueOnCrewai, startQueueFlows } = await import("./queue-flows");
  // D-171: while the SEO agent is on, the kinds with a CrewAI flow run in their flows' runs, not here.
  const crewai = await queueOnCrewai().catch(() => false);
  const jobs = await runDueJobs(await queueHandlers(), now, 10, { excludeKinds: ["backup", "media_generation", "content_export", ...(crewai ? QUEUE_KINDS : [])] });
  if (jobs.done || jobs.retried || jobs.failed) log.info("jobs processed", jobs);
  if (crewai) {
    try {
      const started = (await startQueueFlows(now)).filter((s) => s.runId && !s.existing);
      if (started.length) log.info("queue flows started", { count: started.length, kinds: started.map((s) => s.kind).join(",") });
    } catch (error) {
      log.warn("queue flows start failed", { operation: "queue_flows", err: error });
    }
  }
  await practiceTick(now);
  await calendarReconcileTick();
  await editorialTick(now);
  await seoDraftTick(now);
  await seoScheduleTick(now);
  await retentionTick(now);
  await calendarSyncTick();
  await llmSpendTick(now);
  await costDriftTick(now);
  await agentHealthTick(now);
  await dispatcherHealthTick(now);
}

/**
 * KAN-170 (D-398): the calendar's links and statuses are kept true here, not on every read of the Calendar page
 * (G-PERF-1): a link to a deleted post is cleared, a post-less "in review" goes back to approved, an item follows its
 * published post, and a status that contradicts the pipeline state follows it (seo-intel/calendar.ts reconcileCalendar).
 * Every statement is a conditional UPDATE, so several replicas running it at once agree.
 */
export async function calendarReconcileTick() {
  try {
    const { reconcileCalendar } = await import("./seo-intel/calendar");
    await reconcileCalendar();
  } catch (error) {
    log.warn("calendar reconcile failed", { operation: "calendar_reconcile", err: error });
  }
}

/** Phase 15 (D-356): an email when enabled schedules stop being started by the dispatcher, or a schedule cannot start its flow. */
async function dispatcherHealthTick(now: Date) {
  try {
    const { dispatcherAlertTick } = await import("./seo-agent/dispatcher-alert");
    await dispatcherAlertTick(now);
  } catch (error) {
    log.warn("schedule dispatch check failed", { operation: "dispatcher_alert", err: error });
  }
}

/** Phase 02 (G-RUN-7): an email when the SEO agent stays down and the site falls back to the legacy path, and when it is back. */
async function agentHealthTick(now: Date) {
  try {
    const { agentDownAlertTick } = await import("./seo-agent/agent-down-alert");
    await agentDownAlertTick(now);
  } catch (error) {
    log.warn("SEO agent health check failed", { operation: "agent_health", err: error });
  }
}

/** D-345: LiteLLM budgets read every 15 minutes (one replica claims each round); an email when spend crosses a threshold. */
async function llmSpendTick(now: Date) {
  try {
    const { llmSpendAlertTick } = await import("./seo-agent/llm-spend-alert");
    await llmSpendAlertTick(now);
  } catch (error) {
    log.warn("LLM spend check failed", { operation: "llm_spend_alert", err: error });
  }
}

/** KAN-159 (D-394): once a day, LiteLLM's spend (as the spend check last read it) against the per-call ledger. Read-only. */
async function costDriftTick(now: Date) {
  try {
    const { costDriftTick: tick } = await import("./editorial/costs");
    await tick(now);
  } catch (error) {
    log.warn("LLM cost reconciliation failed", { operation: "llm_cost_drift", err: error });
  }
}

/** D-186: two-way sync with the connected calendar, every few minutes (one replica claims each round). */
async function calendarSyncTick() {
  try {
    const { calendarSyncTick: tick } = await import("./calendars/sync");
    const r = await tick();
    if (r && (r.created || r.updated || r.deleted || r.movedHere || r.clearedHere || r.newItems || r.errors.length)) {
      log.info("calendar sync", { operation: "calendar_sync", created: r.created, updated: r.updated, deleted: r.deleted, movedHere: r.movedHere, clearedHere: r.clearedHere, newItems: r.newItems, errors: r.errors.length });
    }
  } catch (error) {
    log.warn("calendar sync failed", { operation: "calendar_sync", err: error });
  }
}

const retentionState = globalThis as unknown as { __retentionDay?: string };

/** Once a day per replica: finished jobs, expired rate-limit counters, (when configured) old audit entries and discovery decisions older than 30 days. */
async function retentionTick(now: Date) {
  const day = now.toISOString().slice(0, 10);
  if (retentionState.__retentionDay === day) return;
  retentionState.__retentionDay = day;
  try {
    const { pruneOperationalTables } = await import("./retention");
    const removed = await pruneOperationalTables(now);
    if (removed.jobs || removed.rateLimits || removed.auditLog || removed.discoveryDecisions) log.info("old rows removed", { operation: "retention", ...removed });
    const { purgeExpiredReports } = await import("./reports/service");
    const reports = await purgeExpiredReports(now);
    if (reports) log.info("expired reports deleted", { operation: "retention", reports });
  } catch (error) {
    log.warn("retention tick failed", { operation: "retention", err: error });
  }
}

/**
 * The editorial pipeline (D-148): items whose preparation time has come start writing; drafted items move through
 * images, checks and the admin's publishing policy. Database work only: writing and images run in the agent's pods.
 */
async function editorialTick(now: Date) {
  const [{ recordEditorialTick }, { withSpan }] = await Promise.all([import("./metrics"), import("./trace")]);
  const started = performance.now();
  try {
    const { editorialTick: tick } = await import("./editorial/pipeline");
    const r = await withSpan("editorial.tick", {}, async (span) => {
      const done = await tick(now);
      span.setAttributes({ "editorial.drafted": done.drafted, "editorial.advanced": done.advanced, "editorial.scheduled": done.scheduled });
      return done;
    });
    recordEditorialTick("ok", (performance.now() - started) / 1000, r);
    if (r.drafted || r.scheduled) log.info("editorial pipeline", { operation: "editorial_tick", ...r });
  } catch (error) {
    recordEditorialTick("error", (performance.now() - started) / 1000);
    log.warn("editorial tick failed", { operation: "editorial_tick", err: error });
  }
}

/** SEO drafts an admin approved for later: published on the tick their time comes (like scheduled posts). */
async function seoDraftTick(now: Date) {
  try {
    const { publishDueDrafts } = await import("./seo-intel/publish");
    const n = await publishDueDrafts(now);
    if (n) log.info("scheduled seo drafts published", { count: n });
  } catch (error) {
    log.warn("seo draft tick failed", { operation: "seo_draft_tick", err: error });
  }
}

const seoState = globalThis as unknown as { __seoTickAt?: number };

/** SEO intelligence schedules (docs/seo): enqueue due runs; at most every 5 minutes per replica. */
async function seoScheduleTick(now: Date) {
  if (seoState.__seoTickAt && now.getTime() - seoState.__seoTickAt < 5 * 60_000) return;
  seoState.__seoTickAt = now.getTime();
  try {
    const { seoTick } = await import("./seo-intel/jobs");
    const queued = await seoTick(now);
    if (queued) log.info("seo jobs scheduled", { count: queued });
  } catch (error) {
    // Never let SEO scheduling break publishing or other jobs.
    log.warn("seo schedule tick failed", { operation: "seo_tick", err: error });
  }
}

const practiceState = globalThis as unknown as { __practiceRetentionDay?: string };

/** Python practice: collect finished runs nobody polled for, end timed sessions past their deadline, daily retention. */
async function practiceTick(now: Date) {
  const { sweepPendingSubmissions } = await import("./practice/submissions");
  const { expireSessions } = await import("./practice/sessions");
  const swept = await sweepPendingSubmissions(now);
  const expired = await expireSessions(now);
  if (swept || expired) log.info("practice sweep", { submissions: swept, sessionsExpired: expired });
  const day = now.toISOString().slice(0, 10);
  if (practiceState.__practiceRetentionDay !== day) {
    practiceState.__practiceRetentionDay = day;
    const { applyRetention } = await import("./practice/profile");
    await applyRetention(now);
  }
}

/**
 * Image and video generation (D-112): hand waiting jobs to their runner, restart what stopped reporting, and run the
 * direct ones. On its own loop, so a slow image never holds the other jobs back.
 */
export async function mediaTick(now = new Date()) {
  if (await restoring()) return;
  const { mediaJobsWatchdog } = await import("./media-gen/jobs");
  const watch = await mediaJobsWatchdog(now.getTime());
  if (watch.restarted || watch.failed) log.info("media generation jobs", watch);
  const { mediaJobHandler } = await import("./media-gen/direct");
  await runDueJobs({ media_generation: mediaJobHandler() }, now, 3, { kinds: ["media_generation"] });
}

/** Content exports with media files (D-138): expired archives deleted, then at most one export job. */
export async function contentExportTick(now = new Date()) {
  if (await restoring()) return;
  const { contentExportTick: tick } = await import("./content-export/jobs");
  await tick(now);
}

/**
 * A loop that runs `work` now and every `everyMs`, never twice at once (a tick that is still running is skipped). Once
 * the process is draining (lib/drain.ts, D-375) no new tick starts, and a running one is waited for before it exits.
 */
function loop(name: string, everyMs: number, work: () => Promise<void>): NodeJS.Timeout {
  let running = false;
  const tick = async () => {
    if (running || draining()) return;
    running = true;
    try {
      await track(work());
    } catch (error) {
      log.warn(`${name} tick failed`, { operation: name, err: error });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref?.();
  void tick();
  return timer;
}

export function startWorker() {
  const g = globalThis as unknown as { __workerTimer?: NodeJS.Timeout; __publishTimer?: NodeJS.Timeout; __backupTimer?: NodeJS.Timeout; __mediaTimer?: NodeJS.Timeout; __exportTimer?: NodeJS.Timeout };
  if (g.__workerTimer) return;
  g.__publishTimer = loop("publish", 30_000, () => publishTick());
  g.__workerTimer = loop("worker", 30_000, () => workerTick());
  g.__backupTimer = loop("backups", 15_000, async () => (await import("./backup/service")).backupWorkerTick());
  g.__mediaTimer = loop("media_generation", 10_000, () => mediaTick());
  g.__exportTimer = loop("content_export", 15_000, () => contentExportTick());
}
