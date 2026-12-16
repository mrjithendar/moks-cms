import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { drain, draining, drainTimeoutMs, inFlight, installShutdown, resetDrainForTests, track } from "@/lib/drain";
import { enqueue, runDueJobs } from "@/lib/jobs";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

/**
 * A release must not cut a running backup (D-375, lib/drain.ts): on SIGTERM the worker claims nothing new, waits for
 * the job it holds to finish, then exits. Production lost a night's backup to three releases in a row (all 3 attempts
 * ended "the worker running it stopped").
 */

let db: Db;
beforeEach(async () => {
  resetDrainForTests();
  db = await freshDb();
});
afterEach(() => {
  resetDrainForTests();
  setDbForTests(undefined);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function fakeSignals() {
  const handlers = new Map<string, () => void>();
  return { handlers, once: (signal: "SIGTERM" | "SIGINT", fn: () => void) => handlers.set(signal, fn) };
}

describe("the drain's settings", () => {
  it("WORKER_DRAIN_SECONDS defaults to 25 minutes and stays within 0 to 60 minutes", () => {
    expect(drainTimeoutMs({})).toBe(1_500_000);
    expect(drainTimeoutMs({ WORKER_DRAIN_SECONDS: "60" })).toBe(60_000);
    expect(drainTimeoutMs({ WORKER_DRAIN_SECONDS: "0" })).toBe(0);
    expect(drainTimeoutMs({ WORKER_DRAIN_SECONDS: "99999" })).toBe(3_600_000);
    expect(drainTimeoutMs({ WORKER_DRAIN_SECONDS: "-5" })).toBe(1_500_000);
    expect(drainTimeoutMs({ WORKER_DRAIN_SECONDS: "soon" })).toBe(1_500_000);
  });

  it("leaves the signals to Next unless NEXT_MANUAL_SIG_HANDLE is set, and installs once", () => {
    const signals = fakeSignals();
    expect(installShutdown({ env: {}, signals, exit: () => {} })).toBe(false);
    expect(signals.handlers.size).toBe(0);
    expect(installShutdown({ env: { NEXT_MANUAL_SIG_HANDLE: "true" }, signals, exit: () => {} })).toBe(true);
    expect([...signals.handlers.keys()].sort()).toEqual(["SIGINT", "SIGTERM"]);
    expect(installShutdown({ env: { NEXT_MANUAL_SIG_HANDLE: "true" }, signals, exit: () => {} })).toBe(false);
  });
});

describe("on SIGTERM", () => {
  it("waits for the work in flight, then exits 143", async () => {
    const signals = fakeSignals();
    const exits: number[] = [];
    installShutdown({ env: { NEXT_MANUAL_SIG_HANDLE: "1" }, signals, exit: (c) => exits.push(c) });
    const work = deferred();
    void track(work.promise);
    signals.handlers.get("SIGTERM")!();
    expect(draining()).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(exits).toEqual([]); // still waiting for the backup
    work.resolve();
    await vi.waitFor(() => expect(exits).toEqual([143]));
    expect(inFlight()).toBe(0);
  });

  it("exits 130 on SIGINT and does not wait past the limit", async () => {
    const signals = fakeSignals();
    const exits: number[] = [];
    installShutdown({ env: { NEXT_MANUAL_SIG_HANDLE: "1", WORKER_DRAIN_SECONDS: "0" }, signals, exit: (c) => exits.push(c) });
    void track(new Promise(() => {})); // never finishes
    signals.handlers.get("SIGINT")!();
    await vi.waitFor(() => expect(exits).toEqual([130]));
  });

  it("drain reports a timeout with what is left, and idle once nothing runs", async () => {
    void track(new Promise(() => {}));
    expect(await drain(30, 10)).toMatchObject({ outcome: "timeout", left: 1 });
    resetDrainForTests();
    expect(await drain(1000)).toMatchObject({ outcome: "idle", left: 0 });
  });
});

describe("the job queue while draining", () => {
  it("finishes the job it holds and claims no other", async () => {
    const t0 = Date.now();
    await enqueue("backup", { n: 1 }, { runAt: new Date(t0 - 2000) });
    await enqueue("backup", { n: 2 }, { runAt: new Date(t0 - 1000) });
    const started = deferred();
    const release = deferred();
    const seen: unknown[] = [];
    const run = runDueJobs(
      {
        backup: async (p) => {
          seen.push(p.n);
          started.resolve();
          await release.promise;
        },
      },
      new Date(t0),
    );
    await started.promise;
    expect(inFlight()).toBe(1); // the handler is tracked
    const drained = drain(5000, 10);
    release.resolve();
    expect(await drained).toMatchObject({ outcome: "idle" });
    expect(await run).toEqual({ done: 1, retried: 0, failed: 0 });
    expect(seen).toEqual([1]);
    const jobs = await db.select().from(schema.job);
    expect(jobs.map((j) => j.status).sort()).toEqual(["done", "queued"]); // the second waits for the new pod
    expect(await runDueJobs({ backup: async () => {} }, new Date(t0))).toEqual({ done: 0, retried: 0, failed: 0 });
  });
});
