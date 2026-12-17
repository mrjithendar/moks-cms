import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * KAN-211 (D-416, migration 0127): designing cloud experiments. A versioned recipe (AWS Lambda Python vs Go) compiles to
 * a specification with a digest; every prerequisite is probed read-only; a missing tool, service quota, execution role
 * and budget each give a distinct reason with its own remedy, and the owner is told once per new set; resume after
 * approval rechecks drift and prerequisites and queues exactly one job; an unsupported provider or an emulator cannot
 * be a real cloud experiment; LAB_CLOUD_PLANNING=off keeps everything and starts nothing. No cloud is called.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { compileSpec, notRealCloud, RECIPES, digestOf, isRealCloudSpec } = await import("@/lib/lab-experiments/spec");
const { probePrerequisites, TOOL_CATALOGUE, REASON_CODES } = await import("@/lib/lab-experiments/prerequisites");
const planner = await import("@/lib/lab-experiments/planner");
const { budgetFor, liveProbeDeps, policyAllows } = await import("@/lib/lab-experiments/probes-live");
const listRoute = await import("@/app/api/admin/lab/experiments/route");
const approveRoute = await import("@/app/api/admin/lab/experiments/[id]/approve/route");
type ProbeDeps = import("@/lib/lab-experiments/prerequisites").ProbeDeps;
type Reason = import("@/lib/lab-experiments/prerequisites").Reason;

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const WHO = { id: "admin", label: "admin@example.com" };
const NOW = new Date("2026-12-17T06:00:00Z");
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

let db: Db;
let accountId: string;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  const [a] = await db
    .insert(schema.labCloudAccount)
    .values({ name: "Sandbox A", provider: "aws", accountRef: "000000000000", regions: ["eu-central-1"], scope: "team-a", trustRef: "arn:aws:iam::000000000000:role/moks-lab-broker", status: "enabled", approvedBy: "admin", approvedAt: NOW, connectionStatus: "ok" })
    .returning();
  accountId = a!.id;
  currentUser = ADMIN;
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const notifier = () => vi.fn<(subject: string, text: string) => Promise<boolean>>(async () => true);
const input = (over: Record<string, unknown> = {}) => ({ recipeId: "aws-lambda-python-vs-go", experimentId: "lambda-py-go-1", teardownOwner: "Jithendar", accountId, ...over });

/** Every prerequisite present. Each test breaks exactly the one it is about. */
function readyProbes(over: Partial<ProbeDeps> = {}): ProbeDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    labTarget: async () => (calls.push("labTarget"), { state: "ready", detail: "1 Lab node" }),
    account: async (id) => {
      calls.push("account");
      const [a] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, id));
      return a ? { id: a.id, accountRef: a.accountRef, status: a.status, connectionStatus: a.connectionStatus, regions: a.regions as string[], scope: a.scope } : null;
    },
    capability: async (id) => (calls.push(`capability:${id}`), { ok: true, detail: `${id} ok` }),
    quota: async (q) => (calls.push(`quota:${q.name}`), { value: q.minimum * 100, detail: "read" }),
    executionRole: async () => (calls.push("executionRole"), { ok: true, detail: "boundary exists" }),
    budget: async () => (calls.push("budget"), { state: "ok", remainingUsd: 50, detail: "$50 left" }),
    ...over,
  };
}

describe("recipe and specification", () => {
  it("records question, hypothesis, controls, matrix, repeats, tools, capabilities, quotas, identity, region, budget, deadline, evidence and teardown owner", () => {
    const r = compileSpec(input(), NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = r.spec;
    expect(s.recipe).toMatchObject({ id: "aws-lambda-python-vs-go", version: 1 });
    expect(s.researchQuestion.length).toBeGreaterThan(20);
    expect(s.hypothesis.length).toBeGreaterThan(20);
    expect(s.controls.length).toBeGreaterThan(2);
    expect(s.matrix.runtimes.map((x) => x.id).sort()).toEqual(["go", "python"]);
    expect(s.repeats.independentRounds).toBeGreaterThanOrEqual(3);
    expect(s.requiredTools).toEqual(expect.arrayContaining(["terraform", "go", "python3"]));
    expect(s.cloudCapabilities.map((c) => c.id)).toEqual(expect.arrayContaining(["credentials.broker", "lambda.invoke", "logs.read"]));
    expect(s.quotas.length).toBeGreaterThan(0);
    expect(s.identity.boundary).toBe("moks-lab-boundary");
    expect(s.target).toEqual({ kind: "real-cloud", provider: "aws", accountId, region: "eu-central-1" });
    expect(s.budget).toEqual({ capUsd: 5, currency: "USD" });
    expect(new Date(s.deadline).getTime()).toBe(NOW.getTime() + 14 * 86_400_000);
    expect(s.evidence.length).toBeGreaterThan(2);
    expect(s.teardownOwner).toBe("Jithendar");
    // Same input, same digest; a different budget, a different digest.
    expect(compileSpec(input(), NOW)).toEqual(r);
    const other = compileSpec(input({ budgetUsd: 6 }), NOW);
    expect(other.ok && other.digest).not.toBe(r.digest);
  });

  it("the recipe's tools are in the Lab tool catalogue snapshot, which matches lab_tools.toml (parity test in seo-agent)", () => {
    const recipe = RECIPES["aws-lambda-python-vs-go@1"]!;
    for (const t of recipe.requiredTools) expect(TOOL_CATALOGUE.baseCommands.includes(t) || !!TOOL_CATALOGUE.tools[t]).toBe(true);
    const toml = readFileSync(path.resolve("seo-agent/app/data/lab_tools.toml"), "utf8");
    expect(toml).toContain(`[tools.terraform]`);
    expect(toml).toContain(`version = "${TOOL_CATALOGUE.tools.terraform}"`);
  });

  it("an unsupported provider or an emulator cannot be represented as a real cloud experiment", async () => {
    for (const bad of [
      input({ provider: "azure" }),
      input({ provider: "gcp" }),
      input({ endpoint: "http://localhost:4566" }),
      input({ AWS_ENDPOINT_URL: "https://example.com" }),
      input({ emulator: "moto" }),
      input({ title: "ok", calendarItemId: "http://localstack:4566" }),
      input({ region: "localstack" }),
    ]) {
      const r = compileSpec(bad, NOW);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
    expect(notRealCloud(input({ provider: "azure" }))[0]).toMatch(/^unsupported_provider/);
    expect(notRealCloud(input({ endpoint: "http://127.0.0.1:5000" })).some((p) => p.startsWith("emulator"))).toBe(true);
    // The store refuses it too, and keeps nothing.
    await expect(planner.createExperiment(WHO, input({ provider: "azure" }), { db, now: NOW })).rejects.toThrow(/unsupported_provider/);
    await expect(planner.createExperiment(WHO, input({ endpoint: "http://localhost:4566" }), { db, now: NOW })).rejects.toMatchObject({ status: 400, issues: expect.arrayContaining([expect.stringMatching(/^emulator/)]) });
    expect(await db.select().from(schema.labExperiment)).toHaveLength(0);
    // A stored row that is not real-cloud AWS is refused by the database itself.
    const ok = compileSpec(input(), NOW);
    if (!ok.ok) throw new Error("compile");
    const fake = { ...ok.spec, target: { ...ok.spec.target, kind: "emulator" } };
    expect(isRealCloudSpec(fake)).toBe(false);
    await expect(
      db.insert(schema.labExperiment).values({ experimentId: "emu-1", title: "x", recipeId: "r", recipeVersion: 1, region: "eu-central-1", spec: fake, specDigest: digestOf(fake), teardownOwner: "Jithendar", deadline: NOW }),
    ).rejects.toThrow();
    await expect(
      db.insert(schema.labExperiment).values({ experimentId: "emu-2", title: "x", recipeId: "r", recipeVersion: 1, provider: "localstack", region: "eu-central-1", spec: ok.spec, specDigest: ok.digest, teardownOwner: "Jithendar", deadline: NOW }),
    ).rejects.toThrow();
  });
});

describe("prerequisites", () => {
  const spec = () => {
    const r = compileSpec(input(), NOW);
    if (!r.ok) throw new Error(r.problems.join("; "));
    return r.spec;
  };

  it("everything present: no reasons", async () => {
    const report = await probePrerequisites(spec(), { ...readyProbes(), now: NOW });
    expect(report.reasons).toEqual([]);
    expect(report.checks.every((c) => c.ok)).toBe(true);
  });

  it("missing tool, service quota, execution role and budget each give a distinct, actionable reason", async () => {
    const s = spec();
    const tool = await probePrerequisites({ ...s, requiredTools: [...s.requiredTools, "oha"] }, { ...readyProbes(), now: NOW });
    const quota = await probePrerequisites(s, { ...readyProbes({ quota: async (q) => ({ value: q.name === "Concurrent executions" ? 0 : 100, detail: "read" }) }), now: NOW });
    const role = await probePrerequisites(s, { ...readyProbes({ executionRole: async () => ({ ok: false, detail: "NoSuchEntity: moks-lab-boundary" }) }), now: NOW });
    const budget = await probePrerequisites(s, { ...readyProbes({ budget: async () => ({ state: "insufficient", remainingUsd: 1.25, detail: "$1.25 left of the tenant budget" }) }), now: NOW });
    const codes = [tool, quota, role, budget].map((r) => r.reasons.map((x) => x.code));
    expect(codes).toEqual([["tool_missing"], ["quota_insufficient"], ["execution_role_missing"], ["budget_insufficient"]]);
    const [t, q, e, b] = [tool, quota, role, budget].map((r) => r.reasons[0]!) as [Reason, Reason, Reason, Reason];
    expect(t.subject).toBe("tool oha");
    expect(t.remedy).toMatch(/lab_tools\.toml/);
    expect(t.remedy).toMatch(/Phase 21/);
    expect(q.remedy).toMatch(/Request an increase of "Concurrent executions" to at least 10 in eu-central-1/);
    expect(e.remedy).toMatch(/permissions boundary policy moks-lab-boundary/);
    expect(e.remedy).toMatch(/never creates or widens IAM/);
    expect(b.remedy).toMatch(/at least \$5/);
    expect(b.remedy).toMatch(/now \$1\.25 left/);
    expect(new Set([t, q, e, b].map((r) => r.remedy)).size).toBe(4);
    expect(new Set([tool, quota, role, budget].map((r) => r.fingerprint)).size).toBe(4);
    // Every code a probe can give is a known code.
    for (const r of [t, q, e, b]) expect(REASON_CODES).toContain(r.code);
  });

  it("what the probes could not tell is a reason too, never a pass", async () => {
    const report = await probePrerequisites(spec(), {
      ...readyProbes({ quota: async () => ({ value: null, detail: "no reader" }), executionRole: async () => ({ ok: null, detail: "no reader" }), budget: async () => ({ state: "unknown", detail: "no reader" }), labTarget: async () => ({ state: "unavailable", detail: "NotReady" }) }),
      now: NOW,
    });
    expect(report.reasons.map((r) => r.code).sort()).toEqual(["budget_unverified", "execution_role_unverified", "lab_worker_unavailable", "quota_unverified", "quota_unverified"]);
    expect(report.reasons.find((r) => r.code === "lab_worker_unavailable")!.remedy).toMatch(/only on linux-lab/);
  });

  it("probe dependencies can only read: no method creates, attaches, raises or reserves anything", () => {
    const deps = liveProbeDeps({ env: {} });
    expect(Object.keys(deps).sort()).toEqual(["account", "budget", "capability", "executionRole", "labTarget", "quota"]);
    for (const k of Object.keys(deps)) expect(k).not.toMatch(/create|attach|put|raise|request|reserve|grant|install|apply/i);
  });

  it("the live capability checks read the broker settings and the Phase 29 session policy", async () => {
    const off = liveProbeDeps({ env: {} });
    const account = { id: accountId, accountRef: "000000000000", status: "enabled", connectionStatus: "ok", regions: ["eu-central-1"], scope: "team-a" };
    expect(await off.capability("credentials.broker", { account, region: "eu-central-1" })).toMatchObject({ ok: false });
    expect(await off.capability("lambda.invoke", { account, region: "eu-central-1" })).toMatchObject({ ok: true });
    // The session policy does not allow reading log events yet: the planner says so instead of widening it.
    const logs = await off.capability("logs.read", { account, region: "eu-central-1" });
    expect(logs).toMatchObject({ ok: false });
    expect(policyAllows(JSON.stringify({ Statement: [{ Effect: "Allow", Action: ["logs:*"] }] }), "logs:FilterLogEvents")).toBe(true);
    expect(await off.quota({ service: "lambda", name: "Concurrent executions", minimum: 10 } as never, { account, region: "eu-central-1" })).toEqual({ value: null, detail: expect.any(String) });
  });

  it("the live budget check reads the Phase 31 budget and usage without reserving anything", async () => {
    expect(await budgetFor(db, "team-a", 5, NOW)).toMatchObject({ state: "missing" });
    await db.insert(schema.labCloudBudget).values({ tenant: "team-a", experimentUsd: "10", dailyUsd: "20", monthlyUsd: "100" });
    expect(await budgetFor(db, "team-a", 5, NOW)).toMatchObject({ state: "ok", remainingUsd: 10 });
    // $17 already reserved today leaves $3 of the day: a $5 experiment does not fit.
    await db.insert(schema.labCloudReservation).values({ experimentId: "other-1", tenant: "team-a", accountId, estimateUsd: "17", status: "reserved", maxResources: 1, maxInvocations: 1, maxRuntimeSeconds: 60, createdAt: NOW });
    const short = await budgetFor(db, "team-a", 5, NOW);
    expect(short).toMatchObject({ state: "insufficient", remainingUsd: 3 });
    expect(short.detail).toContain("$17.00 of $20.00");
    // Read-only: still exactly one reservation.
    expect(await db.select().from(schema.labCloudReservation)).toHaveLength(1);
  });
});

describe("planner", () => {
  it("draft → waiting (owner told once per new set of reasons) → fixed → ready → approved → resume queues exactly one job", async () => {
    const notify = notifier();
    let budgetOk = false;
    const probes = readyProbes({ budget: async () => (budgetOk ? { state: "ok", detail: "$50 left" } : { state: "missing", detail: "No budget for team-a" }) });
    const deps = { db, now: NOW, probes, notify, env: {} };

    const draft = await planner.createExperiment(WHO, input(), deps);
    expect(draft.status).toBe("draft");

    const p1 = await planner.probeExperiment(WHO, "lambda-py-go-1", deps);
    expect(p1.experiment.status).toBe("waiting_for_prerequisites");
    expect(p1.experiment.reasons.map((r) => r.code)).toEqual(["budget_missing"]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatch(/waiting for 1 prerequisite/);
    expect(notify.mock.calls[0]![1]).toMatch(/Set a Lab cloud budget for tenant team-a of at least \$5/);
    expect(notify.mock.calls[0]![1]).not.toMatch(/000000000000:role/);

    // Same reasons again: nobody is told twice.
    await planner.probeExperiment(WHO, "lambda-py-go-1", deps);
    expect(notify).toHaveBeenCalledTimes(1);

    // Approval is refused while something is missing.
    await expect(planner.approveExperiment(WHO, "lambda-py-go-1", draft.specDigest, deps)).rejects.toThrow(/every prerequisite is ready/);

    budgetOk = true;
    const ready = await planner.probeExperiment(WHO, "lambda-py-go-1", deps);
    expect(ready.experiment.status).toBe("ready_for_approval");
    expect(ready.experiment.reasons).toEqual([]);

    // Approving another digest than the current one is refused.
    await expect(planner.approveExperiment(WHO, "lambda-py-go-1", "0".repeat(64), deps)).rejects.toThrow(/different version/);
    const approved = await planner.approveExperiment(WHO, "lambda-py-go-1", ready.experiment.specDigest, deps);
    expect(approved.status).toBe("approved");
    expect(approved.approval).toMatchObject({ digest: draft.specDigest, by: "admin", current: true });

    const calls = probes.calls.length;
    const r1 = await planner.resumeExperiment(WHO, "lambda-py-go-1", deps);
    expect(r1.result).toBe("queued");
    expect(r1.stage).toMatchObject({ stage: "generate", created: true, idempotencyKey: `lambda-py-go-1:${draft.specDigest}:generate` });
    expect(probes.calls.length).toBeGreaterThan(calls); // rechecked before queueing

    const r2 = await planner.resumeExperiment(WHO, "lambda-py-go-1", deps);
    expect(r2.result).toBe("already_queued");
    expect(r2.stage).toMatchObject({ id: r1.stage!.id, created: false });
    const [r3, r4] = await Promise.all([planner.resumeExperiment(WHO, "lambda-py-go-1", deps), planner.resumeExperiment(WHO, "lambda-py-go-1", deps)]);
    expect([r3.result, r4.result]).toEqual(["already_queued", "already_queued"]);
    expect(await db.select().from(schema.labExperimentStage)).toHaveLength(1);

    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'lab.experiment.%' order by created_at`)).map((r) => r.action);
    expect(audits).toEqual(expect.arrayContaining(["lab.experiment.create", "lab.experiment.probe", "lab.experiment.approve", "lab.experiment.queue"]));
    expect(audits.filter((a) => a === "lab.experiment.queue")).toHaveLength(1);
  });

  it("resume after approval rechecks prerequisites: a new gap waits (and tells the owner) instead of queueing", async () => {
    const notify = notifier();
    let quota = 1000;
    const deps = { db, now: NOW, probes: readyProbes({ quota: async () => ({ value: quota, detail: "read" }) }), notify, env: {} };
    const e = await planner.createExperiment(WHO, input(), deps);
    await planner.probeExperiment(WHO, e.experimentId, deps);
    await planner.approveExperiment(WHO, e.experimentId, e.specDigest, deps);
    quota = 0;
    const r = await planner.resumeExperiment(WHO, e.experimentId, deps);
    expect(r.result).toBe("waiting_for_prerequisites");
    expect(r.experiment.reasons.every((x) => x.code === "quota_insufficient")).toBe(true);
    expect(r.notified).toBe(true);
    expect(await db.select().from(schema.labExperimentStage)).toHaveLength(0);
    // Fixed: the approval still holds for the same digest, so resume queues.
    quota = 1000;
    const again = await planner.resumeExperiment(WHO, e.experimentId, deps);
    expect(again.result).toBe("queued");
    expect(await db.select().from(schema.labExperimentStage)).toHaveLength(1);
  });

  it("drift after approval: a revised specification or a recipe changed in Git needs approval again and queues nothing", async () => {
    const deps = { db, now: NOW, probes: readyProbes(), notify: notifier(), env: {} };
    const e = await planner.createExperiment(WHO, input(), deps);
    await planner.probeExperiment(WHO, e.experimentId, deps);
    await planner.approveExperiment(WHO, e.experimentId, e.specDigest, deps);

    const revised = await planner.reviseExperiment(WHO, e.experimentId, input({ budgetUsd: 7 }), deps);
    expect(revised.status).toBe("draft");
    expect(revised.approval?.current).toBe(false);
    const r = await planner.resumeExperiment(WHO, e.experimentId, deps);
    expect(r.result).toBe("needs_approval");
    expect(r.drift.join(" ")).toMatch(/changed after it was approved/);
    expect(await db.select().from(schema.labExperimentStage)).toHaveLength(0);

    // A recipe edited in place in Git (same version) is drift too.
    const f = await planner.createExperiment(WHO, input({ experimentId: "lambda-py-go-2" }), deps);
    await planner.probeExperiment(WHO, f.experimentId, deps);
    await planner.approveExperiment(WHO, f.experimentId, f.specDigest, deps);
    const recipe = RECIPES["aws-lambda-python-vs-go@1"]!;
    const before = recipe.repeats.independentRounds;
    recipe.repeats.independentRounds = before + 1;
    try {
      const d = await planner.resumeExperiment(WHO, f.experimentId, deps);
      expect(d.result).toBe("needs_approval");
      expect(d.drift.join(" ")).toMatch(/changed in Git/);
      expect(d.experiment.status).toBe("ready_for_approval");
    } finally {
      recipe.repeats.independentRounds = before;
    }
    expect(await db.select().from(schema.labExperimentStage)).toHaveLength(0);
  });

  it("a resume before approval checks prerequisites and asks for approval; it never queues", async () => {
    const deps = { db, now: NOW, probes: readyProbes(), notify: notifier(), env: {} };
    const e = await planner.createExperiment(WHO, input(), deps);
    const r = await planner.resumeExperiment(WHO, e.experimentId, deps);
    expect(r.result).toBe("needs_approval");
    expect(r.experiment.status).toBe("ready_for_approval");
    expect(await db.select().from(schema.labExperimentStage)).toHaveLength(0);
  });

  it("an approval needs a recent clean check", async () => {
    const deps = { db, now: NOW, probes: readyProbes(), notify: notifier(), env: {} };
    const e = await planner.createExperiment(WHO, input(), deps);
    await planner.probeExperiment(WHO, e.experimentId, deps);
    await expect(planner.approveExperiment(WHO, e.experimentId, e.specDigest, { ...deps, now: new Date(NOW.getTime() + 7 * 3_600_000) })).rejects.toThrow(/older than 6 hours/);
  });

  it("rollback: LAB_CLOUD_PLANNING=off keeps drafts, plans and waiting reasons and starts nothing", async () => {
    const probes = readyProbes({ budget: async () => ({ state: "missing", detail: "none" }) });
    const on = { db, now: NOW, probes, notify: notifier(), env: {} };
    const off = { ...on, env: { LAB_CLOUD_PLANNING: "off" } };
    const e = await planner.createExperiment(WHO, input(), on);
    const waiting = await planner.probeExperiment(WHO, e.experimentId, on);
    expect(waiting.experiment.status).toBe("waiting_for_prerequisites");
    const calls = probes.calls.length;

    const p = await planner.probeExperiment(WHO, e.experimentId, off);
    expect(p.disabled).toBe(true);
    const r = await planner.resumeExperiment(WHO, e.experimentId, off);
    expect(r.result).toBe("disabled");
    await expect(planner.approveExperiment(WHO, e.experimentId, e.specDigest, off)).rejects.toThrow(/planning is off/);
    expect(probes.calls.length).toBe(calls); // nothing was even probed
    const kept = await planner.getExperiment(e.experimentId, off);
    expect(kept.status).toBe("waiting_for_prerequisites");
    expect(kept.reasons.map((x) => x.code)).toEqual(["budget_missing"]);
    expect(await db.select().from(schema.labExperimentStage)).toHaveLength(0);
    // Drafts can still be made and read while off.
    await planner.createExperiment(WHO, input({ experimentId: "kept-draft" }), off);
    expect((await planner.listExperiments(off)).map((x) => x.experimentId).sort()).toEqual(["kept-draft", "lambda-py-go-1"]);
  });
});

describe("routes, migration and alerting", () => {
  it("the admin API lists recipes and makes drafts; approvals need a digest; non-admins are refused", async () => {
    const created = await listRoute.POST(req("/api/admin/lab/experiments", "POST", input()));
    expect(created.status).toBe(201);
    const list = (await (await listRoute.GET(req("/api/admin/lab/experiments"))).json()) as { planning: boolean; recipes: { id: string }[]; experiments: { experimentId: string }[] };
    expect(list.recipes.map((r) => r.id)).toContain("aws-lambda-python-vs-go");
    expect(list.experiments.map((x) => x.experimentId)).toEqual(["lambda-py-go-1"]);
    const refused = await listRoute.POST(req("/api/admin/lab/experiments", "POST", input({ experimentId: "emu", endpoint: "http://localhost:4566" })));
    expect(refused.status).toBe(400);
    const badApprove = await approveRoute.POST(req("/api/admin/lab/experiments/lambda-py-go-1/approve", "POST", {}), { params: Promise.resolve({ id: "lambda-py-go-1" }) });
    expect(badApprove.status).toBe(400);
    currentUser = { ...ADMIN, id: "author", role: "author" };
    expect((await listRoute.GET(req("/api/admin/lab/experiments"))).status).toBe(403);
  });

  it("migration 0127 is additive with a rollback that removes only its own tables", () => {
    const up = readFileSync(path.join(migrationsDir(), "0127_lab_experiment.sql"), "utf8");
    const down = readFileSync(path.resolve("src/db/rollback/0127_lab_experiment.down.sql"), "utf8");
    expect(up.replace(/^--.*$/gm, "")).not.toMatch(/\b(DROP|ALTER TABLE|DELETE FROM|TRUNCATE)\b/i);
    expect(down).toMatch(/DROP TABLE IF EXISTS "lab_experiment_stage"/);
    expect(down).toMatch(/DROP TABLE IF EXISTS "lab_experiment";/);
    expect(down).toMatch(/DELETE FROM "schema_migrations" WHERE "name" = '0127_lab_experiment.sql'/);
    expect(down.replace(/^--.*$/gm, "")).not.toMatch(/lab_cloud_account|lab_infra_approval/);
  });

  it("a waiting experiment is measured and alerted on, and the env file documents the rollback switch", () => {
    const alerts = readFileSync(path.resolve("docs/seo/prometheus-alerts.yml"), "utf8");
    expect(alerts).toContain("alert: LabExperimentWaiting");
    expect(alerts).toContain('moks_lab_experiments{job="jithendar-com", status="waiting_for_prerequisites"}');
    expect(readFileSync(path.resolve("src/lib/metrics.ts"), "utf8")).toContain("moks_lab_experiments");
    expect(readFileSync(path.resolve(".env.example"), "utf8")).toContain("# LAB_CLOUD_PLANNING=on");
    expect(readFileSync(path.resolve("docs/seo/decisions/D-416-lab-cloud-experiment-planner.md"), "utf8")).toContain("## Runbook: experiment waiting");
  });
});
