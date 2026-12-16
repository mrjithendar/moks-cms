import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

// D-184: the agent's callbacks with an Idempotency-Key are done once per route and key (lib/seo-agent/idempotency.ts).
vi.mock("server-only", () => ({}));
let calls = 0;
let answer: () => Promise<unknown> = async () => ({ draftIds: [] });
vi.mock("@/lib/seo-intel/stuck-drafts", () => ({ reconcileDraftsCallback: async () => (calls++, answer()) }));
// KAN-177: the job relay (jobs.py run_job sends an Idempotency-Key); a replayed POST /jobs/run runs the job once.
let jobRuns = 0;
vi.mock("@/lib/seo-agent/callbacks-v4", async (orig) => ({ ...(await orig<typeof import("@/lib/seo-agent/callbacks-v4")>()), runJob: async () => (jobRuns++, { id: `job-${jobRuns}`, status: "succeeded", rows: 1 }) }));

const once = await import("@/lib/seo-agent/idempotency");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { CallbackError } = await import("@/lib/seo-agent/callbacks");

const TOKEN = "c".repeat(40);
const ENV = { ...process.env, SEO_AGENT_CALLBACK_TOKEN: TOKEN };
const call = (headers: Record<string, string> = {}, body: unknown = { olderThanSeconds: 60 }) =>
  handleCallback("POST", "/internal/seo-agent/drafts/reconcile", `Bearer ${TOKEN}`, body, ENV, Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])));
const keys = async (db: Db) => rowsOf<{ route: string; key: string; status: string; run_id: string | null }>(await db.execute(sql`select route, key, status, run_id from seo_callback_requests order by key`));

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  calls = 0;
  answer = async () => ({ draftIds: [] });
});
afterEach(() => setDbForTests(undefined));

describe("callbacks with an Idempotency-Key", () => {
  it("run a replayed job relay request once (KAN-177)", async () => {
    jobRuns = 0;
    const relay = (key?: string) =>
      handleCallback("POST", "/internal/seo-agent/jobs/run", `Bearer ${TOKEN}`, { type: "gsc_sync", trigger: "manual" }, ENV, key ? { "idempotency-key": key, "x-flow-run-id": "run-7" } : {});
    const first = await relay("run-7:gsc_sync_flow:run_job");
    expect(await relay("run-7:gsc_sync_flow:run_job")).toEqual(first);
    expect(first).toEqual({ status: 200, body: { id: "job-1", status: "succeeded", rows: 1 } });
    expect(jobRuns).toBe(1);
    await relay(); // without a key (an older agent), as before
    expect(jobRuns).toBe(2);
  });

  it("do the work once and answer a repeat from the first time", async () => {
    answer = async () => ({ draftIds: ["d1"], at: calls });
    const first = await call({ "Idempotency-Key": "run-1:report_flow:notify", "X-Flow-Run-Id": "run-1" });
    const again = await call({ "Idempotency-Key": "run-1:report_flow:notify" });
    expect(first).toEqual({ status: 200, body: { draftIds: ["d1"], at: 1 } });
    expect(again).toEqual(first);
    expect(calls).toBe(1);
    expect(await keys(db)).toEqual([{ route: "POST /drafts/reconcile", key: "run-1:report_flow:notify", status: "done", run_id: "run-1" }]);
  });

  it("work as before without a key, and keep keys apart", async () => {
    await call();
    await call();
    await call({ "Idempotency-Key": "a" });
    await call({ "Idempotency-Key": "b" });
    expect(calls).toBe(4);
  });

  it("answer a different body under the same key from the first request", async () => {
    await call({ "Idempotency-Key": "k" }, { olderThanSeconds: 60 });
    const r = await call({ "Idempotency-Key": "k" }, { olderThanSeconds: 120 });
    expect(r.status).toBe(200);
    expect(calls).toBe(1);
  });

  it("do not keep an answer that is not a success, so a repeat does the work again", async () => {
    answer = async () => {
      throw new CallbackError("not yet", 409, "conflict");
    };
    expect((await call({ "Idempotency-Key": "k" })).status).toBe(409);
    answer = async () => ({ ok: true });
    expect(await call({ "Idempotency-Key": "k" })).toEqual({ status: 200, body: { ok: true } });
    expect(calls).toBe(2);
  });

  it("tell a second request to wait while the first runs, and let a later one take over a dead first", async () => {
    let release: () => void = () => {};
    answer = () => new Promise((resolve) => (release = () => resolve({ ok: 1 })));
    const first = call({ "Idempotency-Key": "slow" });
    await vi.waitFor(async () => expect((await keys(db)).length).toBe(1));
    expect(await call({ "Idempotency-Key": "slow" })).toMatchObject({ status: 425, body: { code: "in_progress" } });
    release();
    expect((await first).status).toBe(200);
    // A first request whose process died: still in_progress long after.
    await db.execute(sql`insert into seo_callback_requests (route, key, request_hash, started_at) values ('POST /drafts/reconcile', 'dead', 'h', now() - interval '1 hour')`);
    answer = async () => ({ ok: 2 });
    expect(await call({ "Idempotency-Key": "dead" })).toEqual({ status: 200, body: { ok: 2 } });
  });

  it("refuse a key that is not a short visible ASCII string", async () => {
    expect((await call({ "Idempotency-Key": "x".repeat(201) })).status).toBe(400);
    expect((await call({ "Idempotency-Key": "two words" })).status).toBe(400);
    expect(calls).toBe(0);
  });

  it("leave publish's own key (the approval id) to the publish callback", async () => {
    const r = await handleCallback("POST", "/internal/seo-agent/drafts/not-a-uuid/publish", `Bearer ${TOKEN}`, { approvalId: "x", acceptedChangeIds: [] }, ENV, { "idempotency-key": "y" });
    expect(r.status).toBe(400);
    expect(await keys(db)).toEqual([]);
  });

  it("are removed with the run history's log lines", async () => {
    await call({ "Idempotency-Key": "old" });
    await db.execute(sql`update seo_callback_requests set started_at = now() - interval '40 days' where key = 'old'`);
    await call({ "Idempotency-Key": "new" });
    expect(await once.purgeCallbackKeys(db, new Date(Date.now() - 30 * 86_400_000))).toBe(1);
    expect((await keys(db)).map((k) => k.key)).toEqual(["new"]);
  });
});

describe("without the key table", () => {
  it("handle the callback as before", async () => {
    await db.execute(sql`drop table seo_callback_requests`);
    expect(await call({ "Idempotency-Key": "k" })).toEqual({ status: 200, body: { draftIds: [] } });
    expect(calls).toBe(1);
  });
});
