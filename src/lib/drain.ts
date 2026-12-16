import { log } from "./log";

/**
 * A graceful stop of the background worker (D-375).
 *
 * Kubernetes stops a pod with SIGTERM and kills it once its terminationGracePeriodSeconds run out. Next.js's own
 * handler exits at once, so a release (a rolling update of jithendar-com-worker) cut every backup in flight: a full
 * backup takes about 15 minutes, the job's lock ran out, another attempt started from the beginning, and on a night of
 * several releases all 3 attempts were used up (production, 2026-12-15 20:49 → 2026-12-16 02:49 UTC).
 *
 * With NEXT_MANUAL_SIG_HANDLE set on the Deployment (Next then leaves the signals to the app), this module takes
 * SIGTERM and SIGINT instead: the process stops claiming new work (every worker loop and runDueJobs check draining()),
 * lets what is already running finish (a backup included: its lock is still renewed, so no other replica takes it, and
 * its heartbeat goes on), then exits with the signal's code. The pages and the agent's callbacks keep answering until
 * then. The wait is bounded by WORKER_DRAIN_SECONDS (default 1500 = 25 min); keep the pod's
 * terminationGracePeriodSeconds above it (jithendar.com: 1800). Past it the process exits anyway, and the job queue
 * hands the job to another replica as before. Without NEXT_MANUAL_SIG_HANDLE nothing changes: Next owns the signals.
 */

const state = globalThis as unknown as { __drain?: { draining: boolean; inFlight: Set<Promise<unknown>>; installed: boolean } };
const s = (state.__drain ??= { draining: false, inFlight: new Set(), installed: false });

export const DEFAULT_DRAIN_SECONDS = 1500;
const MAX_DRAIN_SECONDS = 3600;

/** True once the process was asked to stop: claim nothing new. */
export function draining(): boolean {
  return s.draining;
}

/** Work the drain waits for (a worker loop's tick). Returns the same promise. */
export function track<T>(work: Promise<T>): Promise<T> {
  s.inFlight.add(work);
  const done = () => s.inFlight.delete(work);
  work.then(done, done);
  return work;
}

export function inFlight(): number {
  return s.inFlight.size;
}

/** WORKER_DRAIN_SECONDS, bounded to 0…3600; anything unreadable is the default. */
export function drainTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.WORKER_DRAIN_SECONDS?.trim();
  const n = raw ? Number(raw) : DEFAULT_DRAIN_SECONDS;
  const secs = Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_DRAIN_SECONDS) : DEFAULT_DRAIN_SECONDS;
  return Math.round(secs * 1000);
}

/** Stop claiming work and wait for what runs to finish, at most timeoutMs. */
export async function drain(timeoutMs: number, checkEveryMs = 30_000): Promise<{ outcome: "idle" | "timeout"; waitedMs: number; left: number }> {
  s.draining = true;
  const started = Date.now();
  while (s.inFlight.size > 0 && Date.now() - started < timeoutMs) {
    const left = timeoutMs - (Date.now() - started);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...s.inFlight]), new Promise((r) => (timer = setTimeout(r, Math.min(checkEveryMs, Math.max(0, left)))))]);
    clearTimeout(timer);
  }
  return { outcome: s.inFlight.size ? "timeout" : "idle", waitedMs: Date.now() - started, left: s.inFlight.size };
}

type Signals = { once: (signal: "SIGTERM" | "SIGINT", fn: () => void) => unknown };

/**
 * Take SIGTERM and SIGINT when NEXT_MANUAL_SIG_HANDLE is set (instrumentation.ts, every role): drain, then exit with
 * 128 + the signal's number. Returns whether it installed the handlers.
 */
export function installShutdown(opts: { env?: Record<string, string | undefined>; signals?: Signals; exit?: (code: number) => void } = {}): boolean {
  const env = opts.env ?? process.env;
  if (!env.NEXT_MANUAL_SIG_HANDLE || s.installed) return false;
  s.installed = true;
  const signals = opts.signals ?? process;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const timeoutMs = drainTimeoutMs(env);
  let stopping = false;
  const stop = (signal: "SIGTERM" | "SIGINT") => {
    if (stopping) return;
    stopping = true;
    log.info("worker draining", { event: "worker_drain", signal, inFlight: s.inFlight.size, timeoutSeconds: Math.round(timeoutMs / 1000) });
    void drain(timeoutMs)
      .then((r) => log[r.outcome === "idle" ? "info" : "warn"]("worker drained", { event: "worker_drained", signal, outcome: r.outcome, waitedMs: r.waitedMs, left: r.left }))
      .catch((err: unknown) => log.warn("worker drain failed", { event: "worker_drained", signal, err }))
      .finally(() => exit(signal === "SIGINT" ? 130 : 143));
  };
  signals.once("SIGTERM", () => stop("SIGTERM"));
  signals.once("SIGINT", () => stop("SIGINT"));
  return true;
}

/** Tests only. */
export function resetDrainForTests(): void {
  s.draining = false;
  s.inFlight.clear();
  s.installed = false;
}
