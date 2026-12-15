import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Phase 10 (D-183): the workflows board, agents and their execution history (migration 0080), the registry skills'
 * management API and pages, and retrying a failed run from the console. The SEO agent is a fake fetch; its answers for
 * GET /agents and GET /skills/registry are copies of what the agent serves (tests/fixtures/seo-agent/, checked by
 * seo-agent/tests/test_agent_admin.py).
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/crewai/flows", useSearchParams: () => new URLSearchParams(), redirect: () => {}, notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { workflowBoard, EDITORIAL_WORKFLOWS } = await import("@/lib/editorial/workflows");
const { agentStats, agentExecutions, hasAgentExecutions, skillUsage } = await import("@/lib/editorial/agents");
const { clearAgentCache } = await import("@/lib/seo-agent/endpoint");
const runRoute = await import("@/app/api/admin/crewai/runs/[id]/route");
const skillRoute = await import("@/app/api/admin/crewai/skills/[name]/route");
const { WorkflowBoard } = await import("@/components/crewai/WorkflowBoard");
const { createElement } = await import("react");
const { default: AgentsPage } = await import("@/app/admin/crewai/agents/page");
const { default: AgentPage } = await import("@/app/admin/crewai/agents/[ref]/page");
const { default: SkillsPage } = await import("@/app/admin/(growth)/automation/skills/page");
const { default: SkillPage } = await import("@/app/admin/(growth)/automation/skills/registry/[name]/page");
const { renderToStaticMarkup } = await import("react-dom/server");

const FIXTURES = path.resolve(import.meta.dirname, "fixtures/seo-agent");
const AGENTS = JSON.parse(readFileSync(path.join(FIXTURES, "agents.json"), "utf8")) as { crews: { name: string }[]; agents: { ref: string; name: string }[] };
const REGISTRY = JSON.parse(readFileSync(path.join(FIXTURES, "skill-registry.json"), "utf8")) as { skills: { name: string }[] };

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const env = { ...process.env };
const NEW_RUN = "11111111-2222-4333-8444-555555555555";
const VA = "visual_quality.visual_auditor";

const req = (url: string, method = "GET", body?: unknown, origin = "https://jithendar.com") =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin, host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

let db: Db;
let agentCalls: { method: string; path: string; body: unknown }[];
let agentReply: (path: string, body: unknown, method: string) => { status: number; json: unknown } | undefined;

const WORKFLOW_DEFS = {
  items: [
    { name: "find_content_topics_flow", version: "1", declared: true, description: "", inputs_schema: { type: "object", properties: {} }, triggers: { manual: true, approval: false, schedule: true, mcp: false, events: [] }, upstream: [], downstream: [], retry: { retryable: true, on: ["error", "timeout"], max_attempts: 3, attempts_now: 1 }, timeout_s: 900, max_concurrent: 1, credentials: [] },
    { name: "draft_topic_flow", version: "1", declared: true, description: "", inputs_schema: { type: "object", properties: {} }, triggers: { manual: false, approval: false, schedule: false, mcp: false, events: [{ on: "content_research_agent_flow", status: ["succeeded"] }] }, upstream: [], downstream: [], retry: { retryable: false, on: [], max_attempts: null, attempts_now: 1 }, timeout_s: null, max_concurrent: null, credentials: null },
    { name: "publish_flow", version: "1", declared: false, description: "", inputs_schema: { type: "object", properties: {} }, triggers: { manual: false, approval: true, schedule: false, mcp: false, events: [] }, upstream: [], downstream: [], retry: { retryable: false, on: [], max_attempts: null, attempts_now: 1 }, timeout_s: null, max_concurrent: null, credentials: null },
  ],
};

async function seedRun(s: { flow: string; status?: string; error?: string | null; started?: string; finished?: string | null; trigger?: string; inputs?: Record<string, unknown>; attempt?: number; maxAttempts?: number; cost?: number }): Promise<string> {
  const id = randomUUID();
  const started = s.started ?? new Date().toISOString();
  const status = s.status ?? "succeeded";
  const finished = s.finished === undefined ? (["queued", "running", "retrying"].includes(status) ? null : new Date(new Date(started).getTime() + 65_000).toISOString()) : s.finished;
  await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, inputs, error, started_at, finished_at, triggered_by, correlation_id, cost_usd, attempt, max_attempts)
    values (${id}::uuid, ${s.flow}, ${id}, ${status}, ${JSON.stringify(s.inputs ?? {})}::jsonb, ${s.error ?? null}, ${started}::timestamptz, ${finished}::timestamptz, ${s.trigger ?? "cron"}, ${id}, ${s.cost ?? 0}, ${s.attempt ?? 1}, ${s.maxAttempts ?? 1})`);
  return id;
}

async function seedExecution(e: { agent?: string; status?: "completed" | "failed" | "budget"; runId?: string | null; code?: string | null; message?: string | null; started?: string; tokens?: number; cost?: number; skills?: string[]; ms?: number }) {
  const ref = e.agent ?? VA;
  const [crew, agent] = ref.split(".");
  const started = e.started ?? new Date().toISOString();
  await db.execute(sql`insert into seo_agent_executions (execution_id, run_id, crew, agent, agent_ref, status, error_code, error_message, model_alias, models, llm_calls, total_tokens, cost_usd, skills, started_at, finished_at, duration_ms)
    values (${randomUUID()}::uuid, ${e.runId ?? null}::uuid, ${crew}, ${agent}, ${ref}, ${e.status ?? "completed"}, ${e.code ?? null}, ${e.message ?? null}, 'cms-vision', ${"{m1}"}::text[], 1, ${e.tokens ?? 100}, ${e.cost ?? 0.01},
      ${`{${(e.skills ?? ["image-seo@1.0.0"]).join(",")}}`}::text[], ${started}::timestamptz, ${started}::timestamptz, ${e.ms ?? 1000})`);
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  currentUser = ADMIN;
  agentCalls = [];
  agentReply = () => undefined;
  Object.assign(process.env, { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_TOKEN: "a".repeat(40), SEO_AGENT_URL: "http://seo-agent.test:8080" });
  clearAgentCache();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const method = init?.method ?? "GET";
    agentCalls.push({ method, path: u.pathname + u.search, body });
    const custom = agentReply(u.pathname, body, method);
    const r =
      custom ??
      (u.pathname === "/workflows"
        ? { status: 200, json: WORKFLOW_DEFS }
        : u.pathname === "/agents"
          ? { status: 200, json: AGENTS }
          : u.pathname === "/skills/registry"
            ? { status: 200, json: REGISTRY }
            : u.pathname.startsWith("/skills/registry/") && method === "GET"
              ? { status: 200, json: { items: [] } }
              : { status: 202, json: { run_id: NEW_RUN, status: "queued", existing: false } });
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  currentUser = null;
  process.env = { ...env };
  vi.unstubAllGlobals();
});

describe("the workflows board", () => {
  it("lists the ten editorial workflows with their latest run, last failure, next run, attempts and definition", async () => {
    expect(EDITORIAL_WORKFLOWS.map((w) => w.name)).toHaveLength(10);
    const now = new Date();
    const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
    await seedRun({ flow: "find_content_topics_flow", status: "failed", error: "X API: 429 too many requests", started: ago(3) });
    const ok = await seedRun({ flow: "find_content_topics_flow", status: "succeeded", started: ago(1), cost: 0.25 });
    await seedRun({ flow: "draft_topic_flow", status: "running", started: ago(0.1), trigger: "event" });
    await seedRun({ flow: "publish_flow", status: "retrying", started: ago(0.5), attempt: 2, maxAttempts: 3 });
    await seedRun({ flow: "find_content_topics_flow", status: "succeeded", started: ago(24 * 9) }); // outside the 7 days
    // Its schedule is the built-in one migration 0075 seeds (every minute).

    const board = await workflowBoard(now);
    expect(board.agent.reachable).toBe(true);
    const by = new Map(board.cards.map((c) => [c.name, c]));
    const find = by.get("find_content_topics_flow")!;
    expect(find.last?.runId).toBe(ok);
    expect(find.lastFailure?.error).toBe("X API: 429 too many requests");
    expect(find.schedules.map((x) => x.name)).toEqual(["find-content-topics"]);
    expect(find.nextAt).not.toBeNull();
    expect(find.stats).toMatchObject({ runs7d: 2, succeeded7d: 1, failed7d: 1 });
    expect(find.stats.cost7d).toBeCloseTo(0.25);
    expect(find.recent.slice(0, 2)).toEqual(["succeeded", "failed"]);
    expect(find.blocked).toBeNull();
    expect(find.definition?.retry.max_attempts).toBe(3);
    expect(by.get("draft_topic_flow")!.blocked).toBe("Starts only from its trigger.");
    const publish = by.get("publish_flow")!;
    expect(publish.blocked).toMatch(/approval/);
    expect(publish.last).toMatchObject({ status: "retrying", attempt: 2, maxAttempts: 3 });
    // The agent answered without them: not deployed yet, said plainly, never an error.
    expect(by.get("visual_auditor_flow")!.missing).toBe(true);
    expect(by.get("visual_auditor_flow")!.blocked).toMatch(/not on the running SEO agent/);
  });

  it("still shows the runs while the agent does not answer", async () => {
    await seedRun({ flow: "seo_strategist_flow", status: "failed", error: "boom" });
    const board = await workflowBoard(new Date(), undefined, async () => {
      throw new Error("The SEO agent is unreachable.");
    });
    expect(board.agent).toEqual({ reachable: false, error: "The SEO agent is unreachable." });
    expect(board.cards.every((c) => !c.missing && c.definition === null)).toBe(true);
    expect(board.cards.find((c) => c.name === "seo_strategist_flow")!.last?.error).toBe("boom");
  });

  it("renders stages, failures, missing workflows and the actions", async () => {
    await seedRun({ flow: "find_content_topics_flow", status: "failed", error: "X API: 429 too many requests" });
    await seedRun({ flow: "draft_topic_flow", status: "running" });
    // Drawn on AI & automation → Flows (D-312); the old Workflows address redirects there.
    const html = renderToStaticMarkup(createElement(WorkflowBoard, { board: await workflowBoard() }));
    for (const text of ["Topics", "Research and drafting", "Performance", "Find content topics", "Last run failed", "X API: 429 too many requests", "Not on the running SEO agent yet", "Retry", "Cancel run", "Run with parameters"]) expect(html, text).toContain(text);
    expect(html).toContain('href="/admin/crewai/runs?flow=find_content_topics_flow"');
  });
});

describe("retrying a run from the console", () => {
  it("starts a failed, timed-out or cancelled run once more through the agent, linked and audit-logged", async () => {
    for (const status of ["failed", "timed_out", "cancelled"]) {
      const id = await seedRun({ flow: "find_content_topics_flow", status, error: status === "failed" ? "boom" : null });
      const res = await runRoute.POST(req(`/api/admin/crewai/runs/${id}`, "POST", { action: "retry" }), params({ id }));
      expect(res.status, status).toBe(202);
      expect(await res.json()).toMatchObject({ runId: NEW_RUN, existing: false });
      expect(agentCalls.at(-1)).toMatchObject({ method: "POST", path: `/flows/runs/${id}/retry`, body: { actor: "admin@example.com" } });
    }
    const audit = rowsOf<{ action: string; detail: { status: string; newRunId: string } }>(await db.execute(sql`select action, detail from audit_log where action = 'seo.crewai.retry' order by created_at`));
    expect(audit.map((a) => a.detail.status)).toEqual(["failed", "timed_out", "cancelled"]);
    // A test run is a person's to start, so a person may retry it with the same inputs.
    const manualOnly = await seedRun({ flow: "skill_test_flow", status: "failed" });
    expect((await runRoute.POST(req(`/api/admin/crewai/runs/${manualOnly}`, "POST", { action: "retry" }), params({ id: manualOnly }))).status).toBe(202);
    // A workflow newer than the console's list is left to the agent's own start rules, and its refusal is passed on.
    const newer = await seedRun({ flow: "content_performance_audit_flow", status: "failed" });
    agentReply = (p) => (p.endsWith("/retry") ? { status: 403, json: { error: "content_performance_audit_flow cannot be started this way" } } : undefined);
    const refused = await runRoute.POST(req(`/api/admin/crewai/runs/${newer}`, "POST", { action: "retry" }), params({ id: newer }));
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toMatch(/cannot be started/);
    expect(audit[0]!.detail.newRunId).toBe(NEW_RUN);
  });

  it("refuses a succeeded run, a drafting run and a running one; a retrying run starts its next attempt", async () => {
    const done = await seedRun({ flow: "find_content_topics_flow", status: "succeeded" });
    expect((await runRoute.POST(req(`/api/admin/crewai/runs/${done}`, "POST", { action: "retry" }), params({ id: done }))).status).toBe(409);
    const drafting = await seedRun({ flow: "new_article_flow", status: "failed" });
    const r = await runRoute.POST(req(`/api/admin/crewai/runs/${drafting}`, "POST", { action: "retry" }), params({ id: drafting }));
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toMatch(/review queue/);
    const live = await seedRun({ flow: "find_content_topics_flow", status: "running" });
    expect((await runRoute.POST(req(`/api/admin/crewai/runs/${live}`, "POST", { action: "retry" }), params({ id: live }))).status).toBe(409);
    expect(agentCalls.filter((c) => c.path.endsWith("/retry"))).toHaveLength(0);
    const waiting = await seedRun({ flow: "new_article_flow", status: "retrying", attempt: 1, maxAttempts: 3 });
    agentReply = (p) => (p.endsWith("/retry") ? { status: 200, json: { run_id: waiting, status: "retrying", existing: true, retry: "now" } } : undefined);
    const now = await runRoute.POST(req(`/api/admin/crewai/runs/${waiting}`, "POST", { action: "retry" }), params({ id: waiting }));
    expect(now.status).toBe(200);
    expect(await now.json()).toMatchObject({ runId: waiting, existing: true });
  });

  it("is for admins only", async () => {
    const id = await seedRun({ flow: "find_content_topics_flow", status: "failed" });
    currentUser = AUTHOR;
    expect((await runRoute.POST(req(`/api/admin/crewai/runs/${id}`, "POST", { action: "retry" }), params({ id }))).status).toBe(403);
    currentUser = ADMIN;
    expect((await runRoute.POST(req(`/api/admin/crewai/runs/${id}`, "POST", { action: "retry" }, "https://evil.example"), params({ id }))).status).toBe(403);
    expect(agentCalls).toHaveLength(0);
  });
});

describe("agent execution history (migration 0080)", () => {
  it("sums each agent's executions, failures, tokens and cost and lists them with their workflow run", async () => {
    expect(await hasAgentExecutions()).toBe(true);
    const run = await seedRun({ flow: "visual_auditor_flow" });
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    await seedExecution({ runId: run, tokens: 1000, cost: 0.02, ms: 2000, started: at(30) });
    await seedExecution({ runId: run, status: "failed", code: "timeout", message: "no answer in 120 s", tokens: 10, cost: 0, started: at(20) });
    await seedExecution({ status: "budget", code: "budget", message: "the team's budget is spent", started: at(10) });
    await seedExecution({ started: old, status: "failed", code: "invalid_output" }); // outside the 30 days
    await seedExecution({ agent: "editorial_intelligence.writer", skills: ["editorial-writing@1.0.0", "image-seo@1.0.0"] });
    const stats = await agentStats();
    const va = stats.get(VA)!;
    expect(va).toMatchObject({ executions: 3, completed: 1, failed: 1, budget: 1, totalTokens: 1110 });
    expect(va.costUsd).toBeCloseTo(0.03);
    expect(va.lastError?.code).toBe("budget");
    expect(va.topErrors.map((e) => e.code).sort()).toEqual(["budget", "timeout"]);
    expect(stats.get("editorial_intelligence.writer")?.executions).toBe(1);

    const all = await agentExecutions(VA);
    expect(all).toHaveLength(4);
    const errors = await agentExecutions(VA, { status: "errors" });
    expect(errors.map((e) => e.errorCode)).toEqual(expect.arrayContaining(["timeout", "budget", "invalid_output"]));
    expect(errors.every((e) => e.status !== "completed")).toBe(true);
    const inRun = all.find((e) => e.errorCode === "timeout")!;
    expect(inRun).toMatchObject({ runId: run, flow: "visual_auditor_flow", models: ["m1"], skills: ["image-seo@1.0.0"] });
    expect(await agentExecutions("not a ref")).toEqual([]);

    const usage = await skillUsage("image-seo");
    expect(usage.map((u) => [u.flow, u.agentRef, u.executions]).sort()).toEqual([
      ["visual_auditor_flow", VA, 2],
      [null, VA, 1],
      [null, "editorial_intelligence.writer", 1],
    ].sort());
    expect(usage[0]!.versions).toEqual(["1.0.0"]);
    expect(await skillUsage("editorial-writing")).toHaveLength(1);
    expect(await skillUsage("'; drop table x; --")).toEqual([]);
  });

  it("renders the three crews and seven agents with what they did, and one agent's executions", async () => {
    await seedExecution({ status: "failed", code: "timeout", message: "no answer in 120 s" });
    const html = renderToStaticMarkup(await AgentsPage());
    for (const c of AGENTS.crews) expect(html).toContain(c.name);
    for (const a of AGENTS.agents) expect(html).toContain(a.name);
    expect(html).toContain("no answer in 120 s");
    const page = renderToStaticMarkup(await AgentPage({ params: Promise.resolve({ ref: VA }), searchParams: Promise.resolve({}) }));
    expect(page).toContain("Visual Auditor");
    expect(page).toContain("timeout");
    expect(page).toContain("image-seo");
    await expect(AgentPage({ params: Promise.resolve({ ref: "visual_quality.ghost" }), searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(AgentPage({ params: Promise.resolve({ ref: "../etc" }), searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("says so when the agent is off and keeps the history", async () => {
    await seedExecution({});
    agentReply = (p) => (p === "/agents" ? { status: 503, json: { error: "down" } } : undefined);
    const html = renderToStaticMarkup(await AgentsPage());
    expect(html).toContain("did not answer");
    expect(html).toContain(VA);
  });
});

describe("the registry skills API", () => {
  const post = (name: string, body: unknown, origin?: string) => skillRoute.POST(req(`/api/admin/crewai/skills/${name}`, "POST", body, origin), params({ name }));

  it("sends each change to the agent with the admin as the actor, and audit-logs it", async () => {
    agentReply = (p) => (p.endsWith("/deactivate") || p.endsWith("/activate") ? { status: 200, json: { name: "image-seo", active: false, reason: "r", updated_by: "admin@example.com", updated_at: null } } : p.includes("/assign") || p.includes("/reset") || p.endsWith("/unassign") ? { status: 200, json: { agent: VA, git: [], skills: [], removed: [], chars: 0, limits: { skills: 6, chars: 20000 } } } : undefined);
    expect((await post("image-seo", { action: "deactivate", reason: "rewriting it" })).status).toBe(200);
    expect(agentCalls.at(-1)).toMatchObject({ path: "/skills/registry/image-seo/deactivate", body: { actor: "admin@example.com", reason: "rewriting it" } });
    expect((await post("image-seo", { action: "activate" })).status).toBe(200);
    expect((await post("fact-checking", { action: "assign", agent: VA, reason: "try" })).status).toBe(200);
    expect(agentCalls.at(-1)).toMatchObject({ path: "/skills/registry/fact-checking/assign", body: { actor: "admin@example.com", agent: VA, reason: "try" } });
    expect((await post("fact-checking", { action: "unassign", agent: VA })).status).toBe(200);
    expect((await post("fact-checking", { action: "reset", agent: VA })).status).toBe(200);
    expect(agentCalls.at(-1)).toMatchObject({ path: `/skills/registry/fact-checking/assignments/${VA}/reset` });
    const audit = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'seo.crewai.skill.%' order by created_at`)).map((r) => r.action);
    expect(audit).toEqual(["seo.crewai.skill.deactivate", "seo.crewai.skill.activate", "seo.crewai.skill.assign", "seo.crewai.skill.unassign", "seo.crewai.skill.reset"]);
  });

  it("previews without a change and starts a test run as skill_test_flow", async () => {
    agentReply = (p) => (p.endsWith("/preview") ? { status: 200, json: { skill: "image-seo", agent: VA, assigned: true, decision: { status: "loaded", reason: null } } } : undefined);
    const p = await post("image-seo", { action: "preview", agent: VA });
    expect(p.status).toBe(200);
    expect(((await p.json()) as { preview: { decision: { status: string } } }).preview.decision.status).toBe("loaded");
    const t = await post("image-seo", { action: "test", agent: VA, input: { assets: [] }, note: "check" });
    expect(t.status).toBe(202);
    expect(agentCalls.at(-1)).toMatchObject({ path: "/flows/skill_test_flow/kickoff", body: { inputs: { skill: "image-seo", agent: VA, input: { assets: [] }, note: "check" }, triggered_by: "manual", actor: "admin@example.com" } });
    expect(rowsOf(await db.execute(sql`select 1 from audit_log where action = 'seo.crewai.skill.test'`))).toHaveLength(1);
    expect(rowsOf(await db.execute(sql`select 1 from audit_log where action like 'seo.crewai.skill.preview%'`))).toHaveLength(0);
  });

  it("refuses bad names, agents and reasons, passes the agent's refusals on, and never edits a skill's text", async () => {
    expect((await post("Bad Name", { action: "activate" })).status).toBe(404);
    expect((await post("image-seo", { action: "deactivate" })).status).toBe(400); // a reason is required
    expect((await post("image-seo", { action: "assign", agent: "nobody" })).status).toBe(400);
    expect((await post("image-seo", { action: "edit", text: "new instructions" })).status).toBe(400);
    expect((await post("image-seo", { action: "test", agent: VA, input: { big: "x".repeat(160_000) } })).status).toBe(400);
    expect((await post("image-seo", { action: "test", agent: VA, input: { big: "x".repeat(210_000) } })).status).toBe(413);
    expect(agentCalls).toHaveLength(0);
    agentReply = (p) => (p.endsWith("/unassign") ? { status: 422, json: { error: "technical-diagram-review requires image-seo, which visual_quality.visual_auditor would not have" } } : undefined);
    const refused = await post("image-seo", { action: "unassign", agent: VA });
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { error: string }).error).toMatch(/requires image-seo/);
    expect(rowsOf(await db.execute(sql`select 1 from audit_log where action like 'seo.crewai.skill.%'`))).toHaveLength(0);
    expect((await post("image-seo", { action: "activate" }, "https://evil.example")).status).toBe(403);
    currentUser = AUTHOR;
    expect((await post("image-seo", { action: "activate" })).status).toBe(403);
  });
});

describe("the skills pages", () => {
  it("lists the ten versioned skills above the admin's own", async () => {
    const html = renderToStaticMarkup(await SkillsPage());
    expect(html).toContain("Versioned skills");
    for (const s of REGISTRY.skills) expect(html).toContain(`/admin/automation/skills/registry/${s.name}`);
    expect(html).toContain("Your skills");
  });

  it("shows one skill's agents, status, preview and test, and its history", async () => {
    const html = renderToStaticMarkup(await SkillPage({ params: Promise.resolve({ name: "image-seo" }) }));
    for (const text of ["This skill", "Use and testing", "Disable for every agent", "Agents", "Assigned (skill_assignments.yaml)", "Not assigned", "Preview and test", "Test run", "Audit trail", "never here"]) expect(html, text).toContain(text);
    for (const a of AGENTS.agents) expect(html).toContain(`/admin/crewai/agents/${a.ref}`);
    await expect(SkillPage({ params: Promise.resolve({ name: "ghost" }) })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("says the agent is off instead of failing", async () => {
    agentReply = (p) => (p === "/skills/registry" ? { status: 503, json: { error: "down" } } : undefined);
    expect(renderToStaticMarkup(await SkillsPage())).toContain("did not answer");
    expect(renderToStaticMarkup(await SkillPage({ params: Promise.resolve({ name: "image-seo" }) }))).toContain("did not answer");
  });
});
