import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const restore = { running: false };
vi.mock("@/lib/backup/service", async (importOriginal) => ({ ...(await importOriginal<object>()), restoreInProgress: async () => restore.running }));

const { enqueue, runDueJobs } = await import("@/lib/jobs");
const { QUEUE_FLOWS, QUEUE_KINDS, startQueueFlows } = await import("@/lib/queue-flows");
const { saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { SCHEDULABLE_FLOWS, flowInfo } = await import("@/lib/crewai/flows");

/**
 * D-171: queued work runs in CrewAI flow runs while the SEO agent is on. The worker starts a kind's flow when one of its
 * jobs is due and no run of it is going; the flow asks for the next job (POST /queue/<kind>/next) until none is due;
 * each call runs one job through the queue's own claim/retry/fail logic and returns its outcome and log lines.
 */
const env = { ...process.env };
const CB = "c".repeat(40);
const CREW = { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_URL: "http://agent.test", SEO_AGENT_TOKEN: "t".repeat(40) };
const RUN = "4f0c3d1e-9a6b-4c2d-8e7f-0123456789ab";
let db: Db;
const next = (kind: string, headers: Record<string, string> = { "x-flow-run-id": RUN }) =>
  handleCallback("POST", `/internal/seo-agent/queue/${kind}/next`, `Bearer ${CB}`, {}, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB }, headers);

function fakeAgent(answer: (flow: string) => Response = () => Response.json({ run_id: RUN, status: "queued", existing: false })) {
  const kicked: { flow: string; triggeredBy: string; actor: string | null }[] = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const m = /\/flows\/([a-z0-9_]+)\/kickoff$/.exec(String(url));
    if (!m) return new Response("{}", { status: 404 });
    const body = JSON.parse(String(init?.body)) as { triggered_by: string; actor: string | null };
    kicked.push({ flow: m[1]!, triggeredBy: body.triggered_by, actor: body.actor });
    return answer(m[1]!);
  });
  return kicked;
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  Object.assign(process.env, { SITE_URL: "https://jithendar.com", SEO_AGENT_CALLBACK_TOKEN: CB });
  restore.running = false;
});
afterEach(() => {
  process.env = { ...env };
  vi.unstubAllGlobals();
});

describe("the queue flows", () => {
  it("each kind's flow is in the console's list and may be started by the worker (triggered_by cron)", () => {
    expect(QUEUE_KINDS.sort()).toEqual(["content_export", "media_alt_text", "rag_sync", "report", "report_email", "seo", "seo_submit"]);
    for (const flow of Object.values(QUEUE_FLOWS)) {
      expect(flowInfo(flow).group, flow).not.toBe("Other");
      expect(SCHEDULABLE_FLOWS, flow).toContain(flow);
    }
  });
});

describe("startQueueFlows (worker tick, crewai mode)", () => {
  it("starts the flow of each kind with a due job, skips kinds whose flow is running, and leaves the jobs queued", async () => {
    await enqueue("rag_sync", { postId: "p1", action: "upsert" });
    await enqueue("seo_submit", { urls: ["https://jithendar.com/a"] });
    await enqueue("report_email", { reportId: "r" }, { runAt: new Date(Date.now() + 3_600_000) }); // not due yet
    await enqueue("backup", { op: "backup" }); // never a queue flow's
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by) values (gen_random_uuid(), 'search_submission_flow', 'site', 'running', 'cron')`);
    const kicked = fakeAgent();
    const r = await startQueueFlows(new Date(), { env: CREW });
    expect(kicked).toEqual([{ flow: "rag_sync_flow", triggeredBy: "cron", actor: "job queue" }]);
    expect(r).toEqual([
      { kind: "rag_sync", flow: "rag_sync_flow", due: 1, runId: RUN, existing: false },
      { kind: "seo_submit", flow: "search_submission_flow", due: 1, active: true },
    ]);
    const statuses = rowsOf<{ kind: string; status: string }>(await db.execute(sql`select kind, status from job order by kind`));
    expect(statuses.every((s) => s.status === "queued")).toBe(true);
  });

  it("an agent that refuses: the jobs wait for the next tick", async () => {
    await enqueue("media_alt_text", { runId: "x" });
    fakeAgent(() => Response.json({ error: "flow switched off in the admin" }, { status: 409 }));
    expect(await startQueueFlows(new Date(), { env: CREW })).toEqual([{ kind: "media_alt_text", flow: "alt_text_flow", due: 1, error: "flow switched off in the admin" }]);
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from job`))[0]!.status).toBe("queued");
  });

  it("nothing due: no call to the agent", async () => {
    const kicked = fakeAgent();
    expect(await startQueueFlows(new Date(), { env: CREW })).toEqual([]);
    expect(kicked).toEqual([]);
  });
});

describe("POST /queue/<kind>/next", () => {
  it("runs the next due job of the kind with the queue's own rules, keeps the run id, returns outcome and lines", async () => {
    await saveSeoSettings(settingsInput(), "admin");
    // Two jobs enqueued in the same millisecond tie on run_at, and the queue takes either; the earlier run_at makes
    // retention the next one, as the assertions below expect.
    await enqueue("seo", { type: "retention", trigger: "manual" }, { runAt: new Date(Date.now() - 1_000) });
    await enqueue("seo", { type: "outcomes", trigger: "manual" });
    const r = await next("seo");
    expect(r.status).toBe(200);
    const body = r.body as { empty: boolean; id: string; outcome: string; attempt: number; maxAttempts: number; waiting: number; lines: { msg: string; fields: Record<string, unknown> }[] };
    expect(body).toMatchObject({ empty: false, outcome: "done", attempt: 1, waiting: 1 });
    expect(body.lines.find((l) => l.msg === "seo job finished")?.fields).toMatchObject({ operation: "seo_retention", outcome: "succeeded" });
    const [row] = rowsOf<{ status: string; flow_run_id: string }>(await db.execute(sql`select status, flow_run_id::text from job where id = ${body.id}`));
    expect(row).toEqual({ status: "done", flow_run_id: RUN });
    expect((await next("seo")).body).toMatchObject({ outcome: "done", waiting: 0 });
    expect((await next("seo")).body).toEqual({ empty: true, lines: [], droppedLines: 0 });
  });

  it("refuses kinds no flow runs and waits while a restore runs", async () => {
    expect((await next("backup")).status).toBe(404);
    expect((await next("seo_draft")).status).toBe(404);
    await enqueue("rag_sync", { postId: "p1", action: "upsert" });
    restore.running = true;
    expect((await next("rag_sync")).body).toMatchObject({ empty: true, reason: expect.stringContaining("restore") });
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from job`))[0]!.status).toBe("queued");
  });
});

describe("runDueJobs", () => {
  it("reports each job's outcome and records the flow run that claimed it", async () => {
    await enqueue("work", { n: 1 });
    await enqueue("work", { n: 2 });
    const seen: { outcome: string; attempt: number }[] = [];
    let calls = 0;
    const r = await runDueJobs(
      {
        work: async () => {
          if (++calls === 2) throw new Error("boom");
        },
      },
      new Date(),
      10,
      { flowRunId: RUN, onJob: (o) => seen.push({ outcome: o.outcome, attempt: o.attempt }) },
    );
    expect(r).toEqual({ done: 1, retried: 1, failed: 0 });
    expect(seen).toEqual([{ outcome: "done", attempt: 1 }, { outcome: "retry", attempt: 1 }]);
    const runs = rowsOf<{ flow_run_id: string; traceparent: string | null }>(await db.execute(sql`select flow_run_id::text, traceparent from job`));
    expect(runs.map((x) => x.flow_run_id)).toEqual([RUN, RUN]);
    expect(runs.map((x) => x.traceparent)).toEqual([null, null]); // no active span here, so nothing to continue
  });
});
