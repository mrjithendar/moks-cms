import { sql, type SQL } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { draining, track } from "./drain";
import { log } from "./log";
import { currentTraceparent, withQueuedSpan } from "./trace";

/**
 * A small Postgres-backed job queue (no extra service): jobs survive restarts, run once across
 * replicas (FOR UPDATE SKIP LOCKED), retry with exponential backoff and are de-duplicated while
 * pending (unique dedupe_key among queued/running jobs).
 *
 * How a job is held: a worker claims ONE job at a time, which marks it `running`, counts the attempt and gives it a
 * lock (locked_until) that the worker renews while the handler runs. If the worker dies, the lock runs out and the
 * job goes back to `queued`. Whatever the first worker writes afterwards is ignored: every write names the attempt
 * it belongs to (`attempts`), so a claim that was taken over can no longer mark the job done, failed or queued.
 *
 * D-171: a job keeps the traceparent of whoever queued it, and its span continues that trace (or links to it when a
 * CrewAI flow run runs the job, see queue-flows.ts); `flowRunId` names that run on the job row.
 */
export class PermanentJobError extends Error {}

export type JobRow = { id: string; kind: string; payload: Record<string, unknown>; attempts: number; max_attempts: number; traceparent: string | null };
export type JobHandler = (payload: Record<string, unknown>) => Promise<void>;

/** A claim lasts this long unless renewed; the worker renews it this often while a handler runs. */
export const JOB_LOCK_MS = 5 * 60_000;
export const JOB_RENEW_MS = 60_000;

export async function enqueue(kind: string, payload: Record<string, unknown>, opts: { dedupeKey?: string; runAt?: Date; maxAttempts?: number } = {}): Promise<boolean> {
  const db = await getDb();
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into job (kind, dedupe_key, payload, run_at, max_attempts, traceparent)
      values (${kind}, ${opts.dedupeKey ?? null}, ${JSON.stringify(payload)}::jsonb, ${(opts.runAt ?? new Date()).toISOString()}, ${opts.maxAttempts ?? 5}, ${currentTraceparent() ?? null})
      on conflict do nothing
      returning id`),
  );
  return rows.length > 0;
}

/** 1 min, 2 min, 4 min … capped at 1 hour. */
export const backoffMs = (attempt: number) => Math.min(60_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

/** Which kinds a worker takes: only `kinds` when given, never `excludeKinds` (site backups run on their own loop). */
export type KindFilter = { kinds?: string[]; excludeKinds?: string[] };

function kindCondition(f: KindFilter): SQL {
  if (f.kinds?.length) return sql` and kind in (select jsonb_array_elements_text(${JSON.stringify(f.kinds)}::jsonb))`;
  if (f.excludeKinds?.length) return sql` and kind not in (select jsonb_array_elements_text(${JSON.stringify(f.excludeKinds)}::jsonb))`;
  return sql``;
}

/** The next due job, now `running` for this worker (and, D-171, the flow run that claimed it), or null when nothing is due. */
async function claimNext(db: Db, now: Date, lockMs: number, filter: KindFilter = {}, flowRunId: string | null = null): Promise<JobRow | null> {
  const [job] = rowsOf<JobRow>(
    await db.execute(sql`
      update job set status = 'running', attempts = attempts + 1, locked_until = ${new Date(now.getTime() + lockMs).toISOString()}, flow_run_id = ${flowRunId}
      where id = (select id from job where status = 'queued' and run_at <= ${now.toISOString()}${kindCondition(filter)} order by run_at limit 1 for update skip locked)
      returning id, kind, payload, attempts, max_attempts, traceparent`),
  );
  return job ?? null;
}

/** What happened to one job in runDueJobs: done, back in the queue for a retry, failed for good, or taken over. */
export type JobOutcome = { id: string; kind: string; attempt: number; maxAttempts: number; outcome: "done" | "retry" | "failed" | "lost"; error?: string; retryAt?: string; durationMs: number };

export async function runDueJobs(
  handlers: Record<string, JobHandler>,
  now = new Date(),
  limit = 10,
  opts: { lockMs?: number; renewMs?: number; flowRunId?: string; onJob?: (outcome: JobOutcome) => void } & KindFilter = {},
): Promise<{ done: number; retried: number; failed: number }> {
  const db = await getDb();
  const lockMs = opts.lockMs ?? JOB_LOCK_MS;
  const renewMs = opts.renewMs ?? JOB_RENEW_MS;
  // A worker that died mid-job leaves it "running"; hand it back after its lock expires. A job whose every attempt
  // killed its worker ends failed with that reason once its attempts are used up, instead of looping forever (D-340).
  await db.execute(sql`
    update job set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
      finished_at = case when attempts >= max_attempts then ${now.toISOString()}::timestamptz else finished_at end,
      last_error = case when attempts >= max_attempts
        then 'The worker stopped while running this job (its lock expired) on each of ' || attempts || ' attempts; queue it again once the cause is fixed.'
        else last_error end
    where status = 'running' and locked_until < ${now.toISOString()}`);
  const result = { done: 0, retried: 0, failed: 0 };
  for (let i = 0; i < limit; i++) {
    // A process that is stopping (lib/drain.ts, D-375) finishes what it holds and takes nothing new.
    if (draining()) break;
    const job = await claimNext(db, now, lockMs, opts, opts.flowRunId ?? null);
    if (!job) break;
    // Only this attempt of this job: a write after another worker took the job over changes nothing.
    const mine = sql`id = ${job.id} and status = 'running' and attempts = ${job.attempts}`;
    const wrote = async (update: SQL) => rowsOf(await db.execute(sql`${update} where ${mine} returning id`)).length > 0;
    const renew = setInterval(() => {
      void db
        .execute(sql`update job set locked_until = greatest(locked_until, ${new Date(Date.now() + lockMs).toISOString()}::timestamptz) where ${mine}`)
        .catch((err: unknown) => log.warn("job lock renewal failed", { jobId: job.id, kind: job.kind, operation: job.kind, err }));
    }, renewMs);
    renew.unref?.();
    const handler = handlers[job.kind];
    const started = performance.now();
    const outcome: JobOutcome = { id: job.id, kind: job.kind, attempt: job.attempts, maxAttempts: job.max_attempts, outcome: "lost", durationMs: 0 };
    let kept: boolean;
    try {
      if (!handler) throw new PermanentJobError(`no handler for ${job.kind}`);
      // One span per job run, in the trace of whoever queued the job (D-171; linked to it inside a flow run's trace).
      // Tracked, so a stopping process waits for it whoever ran it (a worker loop or a flow's callback; lib/drain.ts).
      await track(
        withQueuedSpan(`job ${job.kind}`, { "job.kind": job.kind, "job.attempt": job.attempts, ...(opts.flowRunId ? { "crewai.run_id": opts.flowRunId } : {}) }, job.traceparent, () =>
          handler(typeof job.payload === "string" ? JSON.parse(job.payload) : job.payload),
        ),
      );
      kept = await wrote(sql`update job set status = 'done', finished_at = ${new Date().toISOString()}, last_error = null`);
      if (kept) {
        result.done++;
        outcome.outcome = "done";
      }
    } catch (error) {
      const message = messageOf(error);
      outcome.error = message;
      if (error instanceof PermanentJobError || job.attempts >= job.max_attempts) {
        kept = await wrote(sql`update job set status = 'failed', finished_at = ${new Date().toISOString()}, last_error = ${message}`);
        if (kept) {
          log.error("job failed", { jobId: job.id, kind: job.kind, attempts: job.attempts, operation: job.kind, err: error });
          result.failed++;
          outcome.outcome = "failed";
        }
      } else {
        const retryAt = new Date(now.getTime() + backoffMs(job.attempts)).toISOString();
        kept = await wrote(sql`update job set status = 'queued', run_at = ${retryAt}, last_error = ${message}`);
        if (kept) {
          log.warn("job will retry", { jobId: job.id, kind: job.kind, attempts: job.attempts, operation: job.kind, err: error });
          result.retried++;
          outcome.outcome = "retry";
          outcome.retryAt = retryAt;
        }
      }
    } finally {
      clearInterval(renew);
    }
    outcome.durationMs = Math.round(performance.now() - started);
    opts.onJob?.(outcome);
    if (!kept) log.warn("job finished after another worker took it over; its result was not recorded", { event: "job_claim_lost", jobId: job.id, kind: job.kind, attempts: job.attempts, operation: job.kind });
  }
  return result;
}

/** For Admin → System status. */
export async function jobSummary() {
  const db = await getDb();
  const rows = rowsOf<{ status: string; n: number }>(await db.execute(sql`select status, count(*)::int as n from job where created_at > now() - interval '7 days' group by status`));
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)])) as Record<string, number>;
}
