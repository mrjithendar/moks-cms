import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const { seoTick } = await import("@/lib/seo-intel/jobs");
const { JOB_FLOWS, RUNNABLE_BY_FLOW, startSeoJob } = await import("@/lib/seo-intel/job-flows");
const { FLOW_OWNED_JOBS, FLOW_OWNED_JOB_SCHEDULES } = await import("@/lib/seo-agent/config");
const { saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { captureLogs, log } = await import("@/lib/log");
const { SCHEDULABLE_FLOWS, flowInfo } = await import("@/lib/crewai/flows");
const { syncHistory } = await import("@/lib/seo-intel/queries");

/**
 * D-170: every SEO job runs as a CrewAI flow run while the SEO agent is on. The scheduler and the Run now buttons start
 * the job's flow (slot as idempotency key, nothing outside CrewAI when the agent does not answer); POST /jobs/run runs
 * any of those jobs for its flow, keeps the run id on the job row and returns the job's log lines for the run log.
 */
const env = { ...process.env };
const CB = "c".repeat(40);
const CREW = { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_URL: "http://agent.test", SEO_AGENT_TOKEN: "t".repeat(40) };
const RUN = "4f0c3d1e-9a6b-4c2d-8e7f-0123456789ab";
let db: Db;
const cb = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  handleCallback("POST", `/internal/seo-agent${path}`, `Bearer ${CB}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB }, headers);
const queuedKinds = async () => rowsOf<{ t: string }>(await db.execute(sql`select payload->>'type' as t from job where kind = 'seo' order by id`)).map((r) => r.t);

type Kicked = { flow: string; body: { inputs: Record<string, unknown>; triggered_by: string; actor: string | null }; idempotencyKey: string | null };
function fakeAgent(answer: (k: Kicked) => Response = () => Response.json({ run_id: RUN, status: "queued", existing: false })) {
  const kicked: Kicked[] = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const m = /\/flows\/([a-z0-9_]+)\/kickoff$/.exec(String(url));
    if (!m) return new Response("{}", { status: 404 });
    const headers = new Headers(init?.headers);
    const k = { flow: m[1]!, body: JSON.parse(String(init?.body)), idempotencyKey: headers.get("idempotency-key") };
    kicked.push(k);
    return answer(k);
  });
  return kicked;
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  Object.assign(process.env, { SITE_URL: "https://jithendar.com", SEO_AGENT_CALLBACK_TOKEN: CB });
});
afterEach(() => {
  process.env = { ...env };
  vi.unstubAllGlobals();
});

describe("which flow runs each SEO job", () => {
  it("every flow a job maps to is in the console's list and may be scheduled", () => {
    for (const [job, flow] of Object.entries(JOB_FLOWS)) {
      expect(flowInfo(flow).group, `${job} → ${flow}`).not.toBe("Other");
      expect(SCHEDULABLE_FLOWS, flow).toContain(flow);
    }
    // Every job type the scheduler can make due has a flow, so none is left to the worker in crewai mode.
    for (const t of ["drafts_digest", "keywords_refresh", "auto_links", "link_check", "dataforseo_keywords", "serp_ranks", "backlinks", "ai_visibility", "x_topic_counts", "retention", "outcomes", ...FLOW_OWNED_JOBS.filter((j) => j !== "drafts_weekly" && j !== "report_weekly" && j !== "report_monthly")]) {
      expect(JOB_FLOWS, t).toHaveProperty(t);
    }
    expect(RUNNABLE_BY_FLOW).not.toContain("x_topic_counts");
  });

  it("every job type the scheduler leaves to a built-in flow schedule has one (Phase 01 row 28, G-DUP-4)", async () => {
    const fs = await import("node:fs");
    const seeded = fs.readFileSync("src/db/migrations/0037_crewai_schedules_crews.sql", "utf8");
    expect(Object.keys(FLOW_OWNED_JOB_SCHEDULES).sort()).toEqual([...FLOW_OWNED_JOBS].sort());
    for (const [job, flow] of Object.entries(FLOW_OWNED_JOB_SCHEDULES)) {
      expect(seeded, `${job} -> ${flow}`).toContain(`'${flow}'`);
      expect(SCHEDULABLE_FLOWS, flow).toContain(flow);
    }
    // recommendations_flow stays the on-demand run; the weekly schedule refreshes the rules.
    expect(JOB_FLOWS.recommendations).toBe("recommendations_flow");
    expect(FLOW_OWNED_JOB_SCHEDULES.recommendations).toBe("weekly_recommendations_flow");
  });
});

describe("startSeoJob", () => {
  it("legacy (no agent): queues the job for the web worker, as before", async () => {
    const r = await startSeoJob({ type: "link_check", trigger: "manual", actor: "Admin" }, { dedupeKey: "seo:link_check:manual" }, { env: { SEO_ORCHESTRATOR: "legacy" } });
    expect(r).toEqual({ queued: true, via: "worker" });
    expect(await queuedKinds()).toEqual(["link_check"]);
  });

  it("crewai: starts the job's flow with the slot, the trigger and the idempotency key; nothing is queued", async () => {
    const kicked = fakeAgent();
    const r = await startSeoJob({ type: "dataforseo_keywords", trigger: "schedule", slot: "2026-12-05" }, { idempotencyKey: "seo:dataforseo_keywords:2026-12-05" }, { env: CREW });
    expect(r).toEqual({ queued: true, via: "crewai", flow: "dataforseo_keywords_flow", runId: RUN, existing: false, href: `/admin/crewai/runs/${RUN}` });
    expect(kicked).toEqual([{ flow: "dataforseo_keywords_flow", body: { inputs: { slot: "2026-12-05" }, triggered_by: "cron", actor: "schedule" }, idempotencyKey: "seo:dataforseo_keywords:2026-12-05" }]);
    expect(await queuedKinds()).toEqual([]);

    const manual = await startSeoJob({ type: "backlinks", trigger: "manual", actor: "Admin" }, {}, { env: CREW });
    expect(manual.flow).toBe("backlinks_flow");
    expect(kicked[1]).toEqual({ flow: "backlinks_flow", body: { inputs: {}, triggered_by: "manual", actor: "Admin" }, idempotencyKey: null });
  });

  it("crewai, agent not answering: says why and runs nothing outside CrewAI", async () => {
    fakeAgent(() => Response.json({ error: "flow switched off in the admin" }, { status: 409 }));
    const r = await startSeoJob({ type: "retention", trigger: "manual" }, {}, { env: CREW });
    expect(r).toEqual({ queued: false, via: "crewai", flow: "retention_flow", error: "flow switched off in the admin" });
    expect(await queuedKinds()).toEqual([]);
  });
});

describe("seoTick in crewai mode", () => {
  it("starts each due job's flow once per slot, leaves the flow-owned types to their schedules, queues nothing", async () => {
    await saveSeoSettings(settingsInput(), "admin");
    const kicked = fakeAgent((k) => Response.json({ run_id: RUN, status: "queued", existing: k.idempotencyKey === "seo:retention:2026-11-09" }));
    const at = new Date("2026-11-09T12:00:00Z"); // a Monday, after every daily hour
    await seoTick(at, CREW);
    const flows = kicked.map((k) => k.flow);
    expect(flows).toEqual(expect.arrayContaining(["retention_flow", "outcomes_flow"]));
    for (const owned of FLOW_OWNED_JOBS) expect(flows).not.toContain(JOB_FLOWS[owned as keyof typeof JOB_FLOWS] ?? `${owned}_flow`);
    for (const k of kicked) {
      expect(k.body.triggered_by).toBe("cron");
      expect(k.idempotencyKey).toMatch(/^seo:[a-z_0-9]+:2026-11-09$/);
      expect(k.body.inputs).toEqual({ slot: "2026-11-09" });
    }
    expect(await queuedKinds()).toEqual([]);

    // A slot whose job has written its row is not asked for again.
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, correlation_id, detail) values ('outcomes', 'schedule', 'succeeded', 'x', '{"slot":"2026-11-09"}'::jsonb)`);
    kicked.length = 0;
    await seoTick(at, CREW);
    expect(kicked.map((k) => k.flow)).not.toContain("outcomes_flow");
  });
});

describe("POST /jobs/run for the SEO jobs' flows", () => {
  it("runs any flow's job, keeps the run id on the job row and returns the job's log lines", async () => {
    await saveSeoSettings(settingsInput(), "admin");
    const r = await cb("/jobs/run", { type: "retention", trigger: "manual" }, { "x-flow-run-id": RUN });
    expect(r.status).toBe(200);
    const body = r.body as { id: string; status: string; lines: { level: string; msg: string; fields: Record<string, unknown> }[]; droppedLines: number };
    expect(body.status).toBe("succeeded");
    expect(body.droppedLines).toBe(0);
    const finished = body.lines.find((l) => l.msg === "seo job finished");
    expect(finished).toMatchObject({ level: "info", fields: { operation: "seo_retention", outcome: "succeeded", flowRunId: RUN } });
    const [row] = rowsOf<{ detail: { flowRunId?: string } }>(await db.execute(sql`select detail from seo_sync_jobs where id = ${body.id}`));
    expect(row!.detail.flowRunId).toBe(RUN);
    // Data sync links the job to its run.
    expect((await syncHistory(10)).rows.find((x) => x.id === body.id)?.flowRunId).toBe(RUN);
  });

  it("names the person who started the flow run on a manual job's row, and returns the job's cost (D-173)", async () => {
    await saveSeoSettings(settingsInput(), "admin");
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, actor) values (${RUN}::uuid, 'retention_flow', 'site', 'running', 'manual', 'team@jithendar.com')`);
    const r = await cb("/jobs/run", { type: "retention", trigger: "manual" }, { "x-flow-run-id": RUN });
    const body = r.body as { id: string; costUsd: number | null };
    expect(body.costUsd).toBeNull(); // retention calls no paid API
    expect((await syncHistory(10)).rows.find((x) => x.id === body.id)?.actor).toBe("team@jithendar.com");
    // Scheduled runs, and runs whose flow run is unknown, stay the agent's.
    const other = "5f0c3d1e-9a6b-4c2d-8e7f-0123456789ab";
    const unknown = await cb("/jobs/run", { type: "outcomes", trigger: "manual" }, { "x-flow-run-id": other });
    expect((await syncHistory(10)).rows.find((x) => x.id === (unknown.body as { id: string }).id)?.actor).toBe("seo-agent");
    const scheduled = await cb("/jobs/run", { type: "outcomes", trigger: "schedule", slot: "2026-12-05" }, { "x-flow-run-id": RUN });
    expect((await syncHistory(10)).rows.find((x) => x.id === (scheduled.body as { id: string }).id)?.actor).toBe("seo-agent");
  });

  it("returns a DataForSEO job's cost and its note", async () => {
    await saveSeoSettings(settingsInput({ dataforseo: { ...(await import("@/lib/seo-intel/settings")).DEFAULT_SEO_SETTINGS.dataforseo, enabled: true } }), "admin");
    Object.assign(process.env, { DATAFORSEO_LOGIN: "login", DATAFORSEO_PASSWORD: "pw" });
    const r = await cb("/jobs/run", { type: "serp_ranks", trigger: "manual" });
    expect(r.body).toMatchObject({ status: "skipped", rows: 0, errorCode: "no_tracked_keywords", costUsd: 0 });
    const row = (await syncHistory(10)).rows.find((x) => x.id === (r.body as { id: string }).id);
    expect(row).toMatchObject({ status: "skipped", errorCode: "no_tracked_keywords", costUsd: 0 });
  });

  it("ignores a malformed run id and refuses job types no flow runs this way", async () => {
    await saveSeoSettings(settingsInput(), "admin");
    const r = await cb("/jobs/run", { type: "outcomes", trigger: "manual" }, { "x-flow-run-id": "not-a-run" });
    const [row] = rowsOf<{ detail: Record<string, unknown> }>(await db.execute(sql`select detail from seo_sync_jobs where id = ${(r.body as { id: string }).id}`));
    expect(row!.detail).not.toHaveProperty("flowRunId");
    expect((await cb("/jobs/run", { type: "x_topic_counts", trigger: "manual" })).status).toBe(400);
    expect((await cb("/jobs/run", { type: "gsc_backfill", trigger: "manual" })).status).toBe(400);
  });
});

describe("captureLogs", () => {
  it("keeps each call's own lines, flat and short, and counts what it leaves out", async () => {
    const [a, b] = await Promise.all([
      captureLogs(async () => {
        log.info("first a", { rows: 3, nested: { no: true }, token: "x".repeat(400) });
        await new Promise((r) => setTimeout(r, 5));
        log.warn("second a", { err: new Error("boom") });
        return "A";
      }),
      captureLogs(async () => {
        log.info("only b");
        log.info("dropped b");
        return "B";
      }, 1),
    ]);
    expect(a.result).toBe("A");
    expect(a.lines.map((l) => [l.level, l.msg])).toEqual([["info", "first a"], ["warn", "second a (Error: boom)"]]);
    expect(a.lines[0]!.fields).toEqual({ rows: 3, token: "x".repeat(300) });
    expect(b.lines.map((l) => l.msg)).toEqual(["only b"]);
    expect(b.dropped).toBe(1);
  });
});
