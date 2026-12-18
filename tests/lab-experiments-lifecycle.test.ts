import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { FAKE_CREDS, OTHER_SANDBOX, REGISTRY, SANDBOX } from "./lab-cloud-helpers";

/**
 * KAN-213 (D-418, migration 0128): the trusted Terraform lifecycle of a Lab cloud experiment, against a fake cloud and
 * a fake Terraform runner: per-experiment encrypted state, rechecks before apply, recorded resources, destroy on every
 * outcome, verification by an independent inventory, handoff of what is left to recovery, and the failure cases the
 * ticket names (partial apply, lost callbacks, worker crash, duplicate execution, failed destroy, timeout, cancel).
 * Nothing here reaches a cloud or linux-lab.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { createAccount, updateAccount } = await import("@/lib/lab-cloud/accounts");
const { setBudget, reserve } = await import("@/lib/lab-cloud/spend");
const { setKillSwitch } = await import("@/lib/lab-cloud/control");
const { submitPlan, approvePlan } = await import("@/lib/lab-cloud/approvals");
const { reconcile, liftQuarantine } = await import("@/lib/lab-cloud/reconciler");
const { sessionPolicy } = await import("@/lib/lab-cloud/broker");
const { runExperiment, requestCancel, recoverRuns, notWiredRunner, RUN_PHASES } = await import("@/lib/lab-experiments/lifecycle/lifecycle");
const { stateBackend, backendArgs } = await import("@/lib/lab-experiments/lifecycle/state");
const { planDigest } = await import("@/lib/lab-cloud/infra-policy");
const { loadLedger } = await import("@/lib/lab-cost/store");
const { costConfig } = await import("@/lib/lab-cost/config");
const { experimentReuseRequest, experimentRunHistory } = await import("@/lib/lab-experiments/lifecycle/history");
const { labRunFinished, reuseBeforeDispatch } = await import("@/lib/lab/run-lifecycle");
const runRoute = await import("@/app/api/admin/lab/experiments/[id]/run/route");
const cancelRoute = await import("@/app/api/admin/lab/experiments/[id]/run/cancel/route");
const recoverRoute = await import("@/app/api/admin/lab/cloud/runs/recover/route");
type CloudResource = import("@/lib/lab-cloud/reconciler").CloudResource;
type LifecycleDeps = import("@/lib/lab-experiments/lifecycle/lifecycle").LifecycleDeps;
type TerraformRunner = import("@/lib/lab-experiments/lifecycle/lifecycle").TerraformRunner;

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const OWNER = { id: "owner", label: "owner@example.com" };
const LAB = { id: null, label: "lab:system" };
const EXP = "exp-lambda-1";
const SRC = "a".repeat(64);
const SPEC_DIGEST = "b".repeat(64);
const FUTURE = new Date(Date.now() + 6 * 3600_000).toISOString();
const PLAN_TEXT = readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8");
/** The fixture plan, for another experiment id (its names and tags carry the id). */
const planFor = (experimentId: string) => JSON.parse(PLAN_TEXT.replaceAll(EXP, experimentId).replaceAll("2026-12-17T20:00:00Z", FUTURE) /* the fixture's fixed moks:expires-at must stay within the next 24 hours */) as Record<string, unknown>;
const PLAN = planFor(EXP);

let db: Db;
let accountId: string;
let approvalId: string;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  currentUser = ADMIN;
  vi.stubEnv("LAB_CLOUD_PROVISIONING", "on");
  const a = await createAccount(OWNER, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${SANDBOX}:role/moks-lab-broker` });
  accountId = (await updateAccount(OWNER, a.id, { action: "enable" }, REGISTRY)).id;
  await setBudget(OWNER, { tenant: "team-a", experimentUsd: 2, dailyUsd: 5, monthlyUsd: 10 });
  await setKillSwitch(OWNER, true, "sandbox trial");
  approvalId = await prepare(EXP);
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
});

/** A queued experiment whose generate stage succeeded for SRC, an approved plan for it and a spend reservation. */
async function prepare(experimentId: string): Promise<string> {
  const now = new Date();
  await db.insert(schema.labExperiment).values({
    experimentId,
    title: "Lambda cold starts",
    recipeId: "lambda-cold-start",
    recipeVersion: 1,
    accountId,
    region: "eu-central-1",
    spec: { target: { kind: "real-cloud", provider: "aws" } },
    specDigest: SPEC_DIGEST,
    status: "queued",
    approvedDigest: SPEC_DIGEST,
    approvedBy: "owner@example.com",
    approvedAt: now,
    queuedAt: now,
    teardownOwner: "owner@example.com",
    deadline: new Date(FUTURE),
  });
  await db.insert(schema.labExperimentStage).values({ experimentId, stage: "generate", specDigest: SPEC_DIGEST, idempotencyKey: `${experimentId}:${SPEC_DIGEST}:generate`, status: "succeeded", detail: { current: SRC } });
  const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId, sourceDigest: SRC, plan: planFor(experimentId) }, { registry: REGISTRY, now });
  await approvePlan(OWNER, approval.id, 60, { now, registry: REGISTRY });
  expect(await reserve(LAB, { experimentId, accountId, estimateUsd: 1 }, { now })).toMatchObject({ status: "reserved" });
  return approval.id;
}

const tags = (exp: string) => ({ "moks:owner": "moks-lab", "moks:experiment": exp, "moks:expires-at": FUTURE });
const fn = (name: string, exp: string): CloudResource => ({ id: `arn:aws:lambda:eu-central-1:${SANDBOX}:function:${name}`, type: "aws_lambda_function", region: "eu-central-1", tags: tags(exp) });
const FOREIGN: CloudResource = { id: `arn:aws:s3:::someone-elses-bucket`, type: "aws_s3_bucket", region: "eu-central-1", tags: { team: "data" } };
const OTHER = fn("moks-lab-exp-other-1-fn", "exp-other-1");

/**
 * A fake sandbox account and Terraform: apply creates `creates` (reporting each unless `lose` names it, failing after
 * `failAfter`), destroy removes what its state holds (minus `forget`) or fails `destroyFails` times, the workload
 * answers per `workload`.
 */
function fake(opts: { creates?: CloudResource[]; lose?: string[]; failAfter?: number; forget?: string[]; destroyFails?: number; workload?: "ok" | "fail" | "hang" | "throw"; duringApply?: () => Promise<void> } = {}) {
  const store = new Map([FOREIGN, OTHER].map((r) => [r.id, r]));
  const creates = opts.creates ?? [fn("moks-lab-exp-lambda-1-py", EXP), fn("moks-lab-exp-lambda-1-go", EXP)];
  const state = new Set<string>();
  const calls = { plan: 0, apply: 0, workload: 0, destroy: 0, removedByRecovery: [] as string[] };
  let destroyFails = opts.destroyFails ?? 0;
  const contexts: unknown[] = [];
  const runner: TerraformRunner = {
    async plan(ctx) {
      contexts.push(ctx);
      calls.plan += 1;
      return planFor(ctx.experimentId);
    },
    async apply(_ctx, onResource) {
      calls.apply += 1;
      await opts.duringApply?.();
      for (const [i, r] of creates.entries()) {
        if (opts.failAfter !== undefined && i >= opts.failAfter) throw new Error("Error: creating Lambda Function: ThrottlingException");
        store.set(r.id, r);
        state.add(r.id);
        if (!opts.lose?.includes(r.id)) await onResource(r);
      }
    },
    async workload(_ctx, signal) {
      calls.workload += 1;
      if (opts.workload === "hang") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      if (opts.workload === "throw") throw new Error("harness crashed");
      return opts.workload === "fail" ? { ok: false, evidence: { invocations: 3 }, detail: "2 of 5 invocations failed" } : { ok: true, evidence: { invocations: 40, p50Ms: 120 } };
    },
    async destroy() {
      calls.destroy += 1;
      if (destroyFails > 0) {
        destroyFails -= 1;
        throw new Error("Error: deleting Lambda Function: timeout");
      }
      for (const id of state) if (!opts.forget?.includes(id)) store.delete(id);
      state.clear();
    },
  };
  const inventory = {
    async list() {
      return [...store.values()];
    },
    async remove(_a: unknown, r: CloudResource) {
      store.delete(r.id);
      calls.removedByRecovery.push(r.id);
    },
  };
  const notices: string[] = [];
  const deps = (over: Partial<LifecycleDeps> = {}): LifecycleDeps => ({
    runner,
    inventory,
    labTarget: async () => ({ state: "ready", detail: "1 Lab node(s) reported." }),
    notify: async (subject) => {
      notices.push(subject);
      return true;
    },
    issue: async (_actor, req) => ({ ok: true, credentials: { ...FAKE_CREDS, expiration: new Date(Date.now() + 900_000) }, identity: { account: SANDBOX, arn: `arn:aws:sts::${SANDBOX}:assumed-role/moks-lab-broker/moks-lab-${req.experimentId}` }, sessionId: "s1", sessionName: `moks-lab-${req.experimentId}`, expiresAt: new Date(Date.now() + 900_000) }),
    gate: { registry: REGISTRY },
    workerId: "worker-a",
    cancelPollMs: 10,
    destroyAttempts: 3,
    ...over,
  });
  /** A resource a crashed worker's apply created: in the cloud and in the run's state. */
  const adopt = (r: CloudResource) => {
    store.set(r.id, r);
    state.add(r.id);
  };
  return { store, calls, deps, notices, contexts, adopt, held: () => [...store.keys()] };
}

const run = async (id: string) => (await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.id, id)))[0]!;
const resources = async () => db.select().from(schema.labCloudResource).where(eq(schema.labCloudResource.experimentId, EXP));
const audits = async () => rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'lab.experiment.run.%' order by created_at, action`)).map((r) => r.action);
const quarantined = async () => (await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, accountId)))[0]!.quarantinedAt !== null;
function done(r: Awaited<ReturnType<typeof runExperiment>>) {
  if (r.status !== "done") throw new Error(`expected done, got ${r.status}`);
  return r.run;
}

describe("remote state (KAN-213)", () => {
  it("gives each experiment its own encrypted state key with a lock file, and a session only its own prefix", () => {
    const b = stateBackend({ accountRef: SANDBOX, region: "eu-central-1", experimentId: EXP }, {});
    expect(b).toEqual({ bucket: `moks-lab-tfstate-${SANDBOX}`, key: `experiments/${EXP}/terraform.tfstate`, region: "eu-central-1", encrypt: true, use_lockfile: true });
    expect(stateBackend({ accountRef: SANDBOX, region: "eu-central-1", experimentId: "exp-two-1" }, {}).key).not.toBe(b.key);
    expect(stateBackend({ accountRef: SANDBOX, region: "eu-central-1", experimentId: EXP }, { LAB_TF_STATE_KMS_KEY: "alias/moks-lab-state" }).kms_key_id).toBe("alias/moks-lab-state");
    expect(backendArgs(b)).toEqual([`-backend-config=bucket=moks-lab-tfstate-${SANDBOX}`, "-backend-config=encrypt=true", `-backend-config=key=experiments/${EXP}/terraform.tfstate`, "-backend-config=region=eu-central-1", "-backend-config=use_lockfile=true"]);
    expect(() => stateBackend({ accountRef: SANDBOX, region: "eu-central-1", experimentId: "../other" }, {})).toThrow();
    const stmts = JSON.parse(sessionPolicy({ accountRef: SANDBOX, region: "eu-central-1", experimentId: EXP })).Statement as { Sid: string; Resource: unknown; Condition?: unknown }[];
    const byId = Object.fromEntries(stmts.map((s) => [s.Sid, s]));
    expect([byId.ExperimentStateOnly!.Resource].flat()).toEqual([`arn:aws:s3:::moks-lab-tfstate-${SANDBOX}/experiments/${EXP}/*`]);
    expect(byId.ExperimentStateList!.Condition).toEqual({ StringLike: { "s3:prefix": [`experiments/${EXP}/*`] } });
  });
});

describe("run lifecycle (KAN-213)", () => {
  it("applies, runs the approved workload, saves evidence, destroys and verifies by inventory; scoped to its experiment", async () => {
    const f = fake();
    const purposes: (string | undefined)[] = [];
    const issue = f.deps().issue!;
    const r = done(await runExperiment(LAB, EXP, f.deps({ issue: async (a, q) => (purposes.push(q.purpose), issue(a, q)) })));
    // The apply runs on an experiment session; destroy asks for a delete-only cleanup session (D-441).
    expect(purposes).toEqual([undefined, "cleanup"]);
    expect(r).toMatchObject({ phase: "completed", outcome: "succeeded", approvalId, sourceDigest: SRC, stateKey: `experiments/${EXP}/terraform.tfstate`, destroyAttempts: 1, takeovers: 0 });
    for (const t of ["applyStartedAt", "appliedAt", "workloadStartedAt", "workloadEndedAt", "destroyStartedAt", "destroyedAt", "verifiedAt"] as const) expect(r[t]).toBeInstanceOf(Date);
    expect(r.evidence).toMatchObject({ invocations: 40, outcome: "succeeded" });
    // The sanitised inventory: ids, types and ownership only, no tags or values.
    expect(r.inventoryBefore).toEqual([
      { id: OTHER.id, type: "aws_lambda_function", region: "eu-central-1", experiment: "exp-other-1", ownership: "verified" },
      { id: FOREIGN.id, type: "aws_s3_bucket", region: "eu-central-1", experiment: null, ownership: "foreign" },
    ]);
    expect(r.inventoryAfter).toEqual([]);
    expect(f.held().sort()).toEqual([FOREIGN.id, OTHER.id].sort()); // nothing else touched
    expect((await resources()).map((x) => x.state)).toEqual(["deleted", "deleted"]);
    const [approval] = await db.select().from(schema.labInfraApproval).where(eq(schema.labInfraApproval.id, approvalId));
    expect(approval!.status).toBe("applied");
    expect((await db.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.experimentId, EXP)))[0]!.status).toBe("released");
    expect(f.contexts[0]).toMatchObject({ backend: { key: `experiments/${EXP}/terraform.tfstate`, encrypt: true, use_lockfile: true } });
    expect(await audits()).toEqual(["lab.experiment.run.claimed", "lab.experiment.run.completed"]);
    // Duplicate execution of the same approval finds the run; nothing is applied again.
    expect(await runExperiment(LAB, EXP, f.deps({ workerId: "worker-b" }))).toMatchObject({ status: "duplicate", run: { id: r.id } });
    expect(f.calls.apply).toBe(1);
  });

  it("destroys after a failed, timed-out, cancelled or crashed workload", async () => {
    for (const [i, mode] of (["fail", "throw", "hang", "cancel"] as const).entries()) {
      const id = `exp-mode-${i}-x`;
      await prepare(id);
      const f = fake({ creates: [fn(`moks-lab-${id}-py`, id)], workload: mode === "cancel" ? "hang" : mode });
      const pending = runExperiment(LAB, id, f.deps({ workloadTimeoutMs: mode === "hang" ? 50 : 60_000 }));
      if (mode === "cancel") {
        await vi.waitFor(async () => expect((await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.experimentId, id)))[0]?.phase).toBe("running"));
        const [open] = await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.experimentId, id));
        await requestCancel(OWNER, open!.id);
      }
      const r = done(await pending);
      expect(r).toMatchObject({ phase: "completed", outcome: { fail: "failed", throw: "failed", hang: "timeout", cancel: "cancelled" }[mode] });
      expect(f.calls.destroy).toBe(1);
      expect(f.held()).not.toContain(`arn:aws:lambda:eu-central-1:${SANDBOX}:function:moks-lab-${id}-py`);
    }
  });

  it("destroys after a partial apply, and finds resources whose callback was lost by the inventory", async () => {
    const f = fake({ failAfter: 1 });
    const r = done(await runExperiment(LAB, EXP, f.deps()));
    expect(r).toMatchObject({ phase: "completed", outcome: "partial_apply", error: expect.stringMatching(/after 1 resource/) });
    expect(f.calls.workload).toBe(0);
    expect(f.calls.destroy).toBe(1);

    // A resource apply created but never reported, and that destroy then missed: only the inventory sees it.
    await prepare("exp-lost-1");
    const lost = fn("moks-lab-exp-lost-1-go", "exp-lost-1");
    const g = fake({ creates: [fn("moks-lab-exp-lost-1-py", "exp-lost-1"), lost], lose: [lost.id], forget: [lost.id] });
    const r2 = done(await runExperiment(LAB, "exp-lost-1", g.deps()));
    expect(r2).toMatchObject({ phase: "cleanup_failed", inventoryAfter: [{ id: lost.id, experiment: "exp-lost-1", ownership: "verified" }] });
    const [row] = await db.select().from(schema.labCloudResource).where(eq(schema.labCloudResource.providerId, lost.id));
    expect(row).toMatchObject({ state: "delete_failed", note: expect.stringMatching(/handed to recovery/) });
    expect(g.notices).toEqual(["Lab experiment exp-lost-1: cleanup not verified"]);
  });

  it("an unresolved resource after a failed destroy blocks completion, alerts the owner and stops provisioning on the account", async () => {
    // The next experiment is approved and reserved before the failure (a quarantined account takes no new reservation).
    await prepare("exp-next-1");
    const f = fake({ destroyFails: 3 });
    const r = done(await runExperiment(LAB, EXP, f.deps()));
    expect(r).toMatchObject({ phase: "cleanup_failed", outcome: "succeeded", destroyAttempts: 3, verifiedAt: null, error: expect.stringMatching(/Destroy failed 3 time/) });
    expect(f.notices).toEqual([`Lab experiment ${EXP}: cleanup not verified`]);
    expect(await quarantined()).toBe(true);
    expect((await resources()).map((x) => x.state)).toEqual(["delete_failed", "delete_failed"]);
    expect(await audits()).toContain("lab.experiment.run.cleanup_failed");
    // No further provisioning on that account: the next experiment waits, nothing is claimed or applied.
    const g = fake();
    expect(await runExperiment(LAB, "exp-next-1", g.deps())).toMatchObject({ status: "waiting", reason: "account_blocked" });
    expect(g.calls.plan).toBe(0);
    // Recovery (Phase 31) removes what is left; the run is verified again and completes. Idempotent.
    expect((await reconcile(LAB, accountId, { list: f.deps().inventory!.list, remove: f.deps().inventory!.remove }, { now: new Date(Date.parse(FUTURE) + 60_000) })).deleted).toHaveLength(2);
    const rec = await recoverRuns(LAB, f.deps());
    expect(rec).toEqual({ recovered: [], verified: [r.id], stillLeft: [] });
    expect(await run(r.id)).toMatchObject({ phase: "completed", verifiedAt: expect.any(Date) });
    expect(await recoverRuns(LAB, f.deps())).toEqual({ recovered: [], verified: [], stillLeft: [] });
    expect(f.held().sort()).toEqual([FOREIGN.id, OTHER.id].sort());
    // The quarantine stays until an admin lifts it (D-415).
    expect(await runExperiment(LAB, "exp-next-1", g.deps())).toMatchObject({ status: "waiting", reason: "account_blocked" });
    await liftQuarantine(OWNER, accountId, "cleaned up");
    // A stray Lab-tagged function of an experiment the CMS does not know is kept for review (D-415) and blocks the
    // account too, until the owner deals with it: here they delete it by hand and the reconciler sees it gone.
    expect(await runExperiment(LAB, "exp-next-1", g.deps())).toMatchObject({ status: "waiting", reason: "account_blocked", detail: expect.stringMatching(/1 unresolved/) });
    await f.deps().inventory!.remove({ accountRef: SANDBOX, regions: ["eu-central-1"] }, OTHER);
    await reconcile(LAB, accountId, { list: f.deps().inventory!.list, remove: f.deps().inventory!.remove }, { now: new Date(Date.parse(FUTURE) + 120_000) });
    expect(done(await runExperiment(LAB, "exp-next-1", g.deps()))).toMatchObject({ phase: "completed" });
  });

  it("a crashed worker's run is taken over and cleaned up, never applied twice; a live lease is left alone", async () => {
    const f = fake();
    // Worker A dies after apply: simulate by a run that is applied, then stuck with an expired lease.
    const created = fn("moks-lab-exp-lambda-1-py", EXP);
    f.adopt(created);
    const [backend] = [stateBackend({ accountRef: SANDBOX, region: "eu-central-1", experimentId: EXP }, {})];
    const [stuck] = await db
      .insert(schema.labExperimentRun)
      .values({ experimentId: EXP, accountId, approvalId, region: "eu-central-1", sourceDigest: SRC, stateBucket: backend.bucket, stateKey: backend.key, phase: "running", leaseOwner: "worker-dead", leaseExpiresAt: new Date(Date.now() + 60_000), applyStartedAt: new Date(), appliedAt: new Date() })
      .returning();
    // While the lease is live, another worker does nothing.
    expect(await runExperiment(LAB, EXP, f.deps({ workerId: "worker-b" }))).toMatchObject({ status: "duplicate", run: { id: stuck!.id } });
    expect(await recoverRuns(LAB, f.deps({ workerId: "worker-b" }))).toEqual({ recovered: [], verified: [], stillLeft: [] });
    await db.update(schema.labExperimentRun).set({ leaseExpiresAt: new Date(Date.now() - 1000) }).where(eq(schema.labExperimentRun.id, stuck!.id));
    const rec = await recoverRuns(LAB, f.deps({ workerId: "worker-b" }));
    expect(rec.recovered).toEqual([stuck!.id]);
    expect(await run(stuck!.id)).toMatchObject({ phase: "completed", outcome: "crashed", takeovers: 1, leaseOwner: "worker-b" });
    expect(f.calls).toMatchObject({ plan: 0, apply: 0, destroy: 1 });
    expect(f.held()).not.toContain(created.id);
    expect(await audits()).toEqual(["lab.experiment.run.takeover", "lab.experiment.run.completed"]);
  });

  it("keeps renewing the lease through a long apply, so Recover leaves the live run alone (KAN-188 finding 10)", async () => {
    let recovered: Awaited<ReturnType<typeof recoverRuns>> | undefined;
    const f = fake({
      duringApply: async () => {
        // Apply runs well past the 0.3 s lease; a Recover from the admin page comes in half way.
        await new Promise((r) => setTimeout(r, 600));
        recovered = await recoverRuns(LAB, f.deps({ workerId: "worker-b", leaseSeconds: 0.3 }));
        await new Promise((r) => setTimeout(r, 300));
      },
    });
    const r = done(await runExperiment(LAB, EXP, f.deps({ leaseSeconds: 0.3, leaseRenewMs: 50 })));
    expect(recovered).toEqual({ recovered: [], verified: [], stillLeft: [] });
    expect(r).toMatchObject({ phase: "completed", outcome: "succeeded", takeovers: 0, leaseOwner: "worker-a" });
    expect(f.calls).toMatchObject({ apply: 1, destroy: 1 });
  });

  it("a worker whose run was taken over stops writing to it and leaves cleanup to the new owner", async () => {
    const f = fake({
      duringApply: async () => {
        // Another worker took the run over while this one was applying.
        await db.update(schema.labExperimentRun).set({ leaseOwner: "worker-b" }).where(eq(schema.labExperimentRun.experimentId, EXP));
      },
    });
    const out = await runExperiment(LAB, EXP, f.deps());
    expect(out).toMatchObject({ status: "lost", run: { leaseOwner: "worker-b", phase: "applying" } });
    expect(f.calls).toMatchObject({ apply: 1, workload: 0, destroy: 0 });
  });

  it("two workers racing on one approval: exactly one applies", async () => {
    const f = fake();
    const out = await Promise.all([runExperiment(LAB, EXP, f.deps({ workerId: "worker-a" })), runExperiment(LAB, EXP, f.deps({ workerId: "worker-b" }))]);
    expect(out.map((o) => o.status).sort()).toEqual(["done", "duplicate"]);
    expect(f.calls.apply).toBe(1);
    expect(await db.select().from(schema.labExperimentRun)).toHaveLength(1);
  });

  it("rechecks before apply: wrong session identity, a changed plan, expired approval or no reservation apply nothing", async () => {
    const f = fake();
    const wrong = done(await runExperiment(LAB, EXP, f.deps({ issue: async (_a, req) => ({ ok: true, credentials: { ...FAKE_CREDS, expiration: new Date() }, identity: { account: OTHER_SANDBOX, arn: "x" }, sessionId: "s", sessionName: `moks-lab-${req.experimentId}`, expiresAt: new Date() }) })));
    expect(wrong).toMatchObject({ phase: "completed", outcome: "failed", applyStartedAt: null, error: expect.stringMatching(/not the sandbox account/) });
    expect(f.calls.apply).toBe(0);

    await prepare("exp-plan-2");
    const changed = { ...PLAN, planned_values: { root_module: { resources: [] } } };
    const g = fake();
    const r = done(await runExperiment(LAB, "exp-plan-2", g.deps({ runner: { ...(g.deps().runner as TerraformRunner), plan: async () => changed } })));
    expect(r).toMatchObject({ outcome: "failed", applyStartedAt: null, error: expect.stringMatching(/plan_changed/) });
    expect(g.calls.apply).toBe(0);

    await prepare("exp-resv-3");
    await db.update(schema.labCloudReservation).set({ status: "released" }).where(eq(schema.labCloudReservation.experimentId, "exp-resv-3"));
    const h = fake();
    expect(done(await runExperiment(LAB, "exp-resv-3", h.deps()))).toMatchObject({ outcome: "failed", error: expect.stringMatching(/no_reservation/) });
    expect(h.calls.apply).toBe(0);
  });

  it("waits queued and alerts once while linux-lab is unavailable; refuses without a runner or with provisioning off", async () => {
    const f = fake();
    const down = f.deps({ labTarget: async () => ({ state: "unavailable", detail: "linux-lab did not report." }) });
    expect(await runExperiment(LAB, EXP, down)).toMatchObject({ status: "waiting", reason: "lab_unavailable", notified: true });
    expect(await runExperiment(LAB, EXP, down)).toMatchObject({ status: "waiting", notified: false });
    expect(f.notices).toEqual([`Lab experiment ${EXP} is waiting`]);
    expect(await db.select().from(schema.labExperimentRun)).toHaveLength(0);
    const [stage] = await db.select().from(schema.labExperimentStage).where(eq(schema.labExperimentStage.stage, "provision"));
    expect(stage).toMatchObject({ status: "queued", detail: { waiting: "lab_unavailable" } });

    await expect(runExperiment(LAB, EXP, f.deps({ runner: notWiredRunner }))).rejects.toMatchObject({ status: 503 });
    await setKillSwitch(OWNER, false, "freeze");
    await expect(runExperiment(LAB, EXP, f.deps())).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/kill switch/) });
    expect(f.calls.plan).toBe(0);
  });

  it("routes: admin only; the default (not wired) runner refuses; cancel and recover", async () => {
    const req = (p: string, method = "POST") => new Request(`https://jithendar.com${p}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" } });
    const params = { params: Promise.resolve({ id: EXP }) };
    const res = await runRoute.POST(req(`/api/admin/lab/experiments/${EXP}/run`), params);
    expect(res.status).toBe(503);
    expect(await db.select().from(schema.labExperimentRun)).toHaveLength(0);
    expect((await runRoute.GET(req(`/api/admin/lab/experiments/${EXP}/run`, "GET"), params)).status).toBe(200);
    expect((await cancelRoute.POST(req(`/api/admin/lab/experiments/${EXP}/run/cancel`), params)).status).toBe(404);
    expect((await recoverRoute.POST(req("/api/admin/lab/cloud/runs/recover"))).status).toBe(200);
    currentUser = { ...ADMIN, role: "author" };
    expect((await runRoute.POST(req(`/api/admin/lab/experiments/${EXP}/run`), params)).status).toBe(403);
    expect((await recoverRoute.POST(req("/api/admin/lab/cloud/runs/recover"))).status).toBe(403);
  });
});

describe("migration 0128 and operations (KAN-213)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0128_lab_experiment_run.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0128_lab_experiment_run.down.sql");
  const exec = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("enforces one open run per experiment, state key and completion; rollback refuses until runs are verified clean", async () => {
    const backend = stateBackend({ accountRef: SANDBOX, region: "eu-central-1", experimentId: EXP }, {});
    const base = { experimentId: EXP, accountId, approvalId, region: "eu-central-1", sourceDigest: SRC, stateBucket: backend.bucket, stateKey: backend.key, leaseOwner: "w", leaseExpiresAt: new Date() };
    const [r] = await db.insert(schema.labExperimentRun).values(base).returning();
    await expect(db.insert(schema.labExperimentRun).values(base)).rejects.toThrow(); // once per approval
    await expect(db.execute(sql`update lab_experiment_run set state_key = 'experiments/other/terraform.tfstate' where id = ${r!.id}`)).rejects.toThrow();
    await expect(db.execute(sql`update lab_experiment_run set phase = 'completed' where id = ${r!.id}`)).rejects.toThrow(); // no outcome, not verified
    await exec(UP); // idempotent
    await expect(exec(DOWN)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/not verified clean/) } });
    await db.update(schema.labExperimentRun).set({ phase: "completed", outcome: "succeeded", verifiedAt: new Date() }).where(eq(schema.labExperimentRun.id, r!.id));
    // Later migrations that depend on runs are rolled back first, newest first (0131, D-421; 0130, D-420; 0129, D-419).
    for (const f of ["0139_lab_brand.down.sql", "0131_lab_publication.down.sql", "0130_lab_media.down.sql", "0129_lab_benchmark.down.sql"]) {
      const later = path.resolve(migrationsDir(), "..", "rollback", f);
      if (existsSync(later)) await exec(later);
    }
    await exec(DOWN);
    expect(await hasTable("lab_experiment_run")).toBe(false);
    expect(await hasTable("lab_cloud_resource")).toBe(true);
    await exec(UP);
    expect(await hasTable("lab_experiment_run")).toBe(true);
  });

  it("documents the lifecycle, its alert, runbook and rollback; meters runs by phase", async () => {
    const alerts = readFileSync(path.resolve("docs/seo/prometheus-alerts.yml"), "utf8");
    expect(alerts).toContain("alert: LabExperimentCleanupFailed");
    expect(readFileSync(path.resolve("docs/seo/alerts-for-minikube-repo.yaml"), "utf8")).toContain("alert: LabExperimentCleanupFailed");
    const doc = path.resolve("docs/seo/decisions/D-418-lab-experiment-lifecycle.md");
    expect(existsSync(doc)).toBe(true);
    expect(readFileSync(doc, "utf8")).toContain("### Runbook: cleanup failed");
    const { renderMetrics } = await import("@/lib/metrics");
    const text = await renderMetrics();
    for (const p of RUN_PHASES) expect(text).toContain(`moks_lab_experiment_runs{phase="${p}"}`);
  });
});

describe("execution history, evidence reuse and cost links of a run (KAN-218/219, D-446)", () => {
  const SWITCHES = { LAB_EVIDENCE_REUSE: "on", LAB_COST_FORECAST: "on" };
  const stub = (env: Record<string, string>) => Object.entries(env).forEach(([k, v]) => vi.stubEnv(k, v));
  const history = async () =>
    rowsOf<{ run_id: string; attempt: number; outcome: string; failure_class: string | null; session: string; recipe_digest: string; input_digest: string; command_digest: string | null; environment: string; evidence_id: string | null; subject: string | null }>(
      await db.execute(sql`select run_id, attempt, outcome, failure_class, session, recipe_digest, input_digest, command_digest, environment, evidence_id::text as evidence_id, subject from lab_execution_outcome order by recorded_at`),
    );
  const costLinks = async () => db.select().from(schema.labCostRunLink);

  it("records each finished run's outcome and links it for cost (success, failure, timeout, cancel), once each", async () => {
    stub(SWITCHES);
    const f = fake();
    const ok = done(await runExperiment(LAB, EXP, f.deps()));
    expect(await history()).toEqual([
      { run_id: ok.id, attempt: 1, outcome: "passed", failure_class: null, session: "clean", recipe_digest: `sha256:${SPEC_DIGEST}`, input_digest: `sha256:${SRC}`, command_digest: `sha256:${planDigest(PLAN)}`, environment: "cloud/eu-central-1/terraform", evidence_id: null, subject: EXP },
    ]);
    const [l] = await costLinks();
    expect(l).toMatchObject({ runId: ok.id, experimentId: EXP, articleId: null, configKey: "lambda-cold-start@1", controlsDigest: null, flowRunIds: [], recordedBy: "lab:system" });
    expect(l!.cleanupSeconds).toEqual(expect.any(Number));
    // A duplicate execution finds the run and reports nothing again.
    expect(await runExperiment(LAB, EXP, f.deps({ workerId: "worker-b" }))).toMatchObject({ status: "duplicate" });
    expect(await history()).toHaveLength(1);
    expect(await costLinks()).toHaveLength(1);

    for (const [i, mode] of (["fail", "hang", "cancel"] as const).entries()) {
      const id = `exp-hist-${i}-x`;
      await prepare(id);
      const g = fake({ creates: [fn(`moks-lab-${id}-py`, id)], workload: mode === "cancel" ? "hang" : mode });
      const pending = runExperiment(LAB, id, g.deps({ workloadTimeoutMs: mode === "hang" ? 50 : 60_000 }));
      if (mode === "cancel") {
        await vi.waitFor(async () => expect((await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.experimentId, id)))[0]?.phase).toBe("running"));
        const [open] = await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.experimentId, id));
        await requestCancel(OWNER, open!.id);
      }
      done(await pending);
    }
    expect((await history()).slice(1).map((h) => [h.outcome, h.failure_class])).toEqual([
      ["failed", "output_mismatch:workload"],
      ["timeout", "timeout:workload"],
      ["inconclusive", "no_observation"],
    ]);
    expect(await costLinks()).toHaveLength(4);

    // The cost ledger now has the run group: one success, its runtime, and an unknown cost (no charge yet), never 0.
    const cfg = costConfig({ LAB_COST_FORECAST: "on" });
    const unit = (await loadLedger({ db, cfg })).units.find((u) => u.experimentId === EXP)!;
    expect(unit).toMatchObject({ runs: 1, attempts: 1, retries: 0, successes: 1, configKey: "lambda-cold-start@1", cost: { state: "unknown" } });
    expect(unit.durationSeconds).toEqual(expect.any(Number));
    // LiteLLM usage booked to the run counts once it is there.
    await db.execute(sql`insert into seo_llm_usage (at, provider, model, purpose, prompt_version, request_id, input_tokens, output_tokens, cost_usd, outcome, run_id)
      values (now(), 'litellm', 'model-a', 'lab_research', 'v1', 'req-1', 100, 0, 0.25, 'ok', ${ok.id})`);
    expect((await loadLedger({ db, cfg })).units.find((u) => u.experimentId === EXP)!.cost).toMatchObject({ state: "known", amount: 0.25, currency: "USD" });
  });

  it("calls neither the history nor the cost ledger with the switches off, and a failing report never fails the run", async () => {
    const f = fake();
    expect(done(await runExperiment(LAB, EXP, f.deps()))).toMatchObject({ phase: "completed", outcome: "succeeded" });
    expect(await history()).toHaveLength(0);
    expect(await costLinks()).toHaveLength(0);
    await prepare("exp-broken-1");
    const g = fake({ creates: [fn("moks-lab-exp-broken-1-py", "exp-broken-1")] });
    const finished = vi.fn(async () => {
      throw new Error("history store is down");
    });
    expect(done(await runExperiment(LAB, "exp-broken-1", g.deps({ finished })))).toMatchObject({ phase: "completed", outcome: "succeeded" });
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it("asks the reuse gate before apply with the run's exact digests; a refusal runs the run", async () => {
    const reuse = vi.fn(async () => ({ reuse: false as const, reason: "no signed evidence" as const }));
    const f = fake();
    const r = done(await runExperiment(LAB, EXP, f.deps({ reuse })));
    expect(reuse).toHaveBeenCalledWith({
      site: "jithendar.com",
      recipeId: "lambda-cold-start",
      recipeVersion: 1,
      recipeDigest: `sha256:${SPEC_DIGEST}`,
      environment: "cloud/eu-central-1/terraform",
      toolchainDigest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      inputDigest: `sha256:${SRC}`,
      commandDigest: `sha256:${planDigest(PLAN)}`,
    });
    expect(f.calls.apply).toBe(1);
    expect(r).toMatchObject({ phase: "completed", outcome: "succeeded" });
    // The real gate never reuses a cloud experiment run: it has no signed, countersigned evidence.
    stub(SWITCHES);
    const [exp] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, EXP));
    expect(await labRunFinished(experimentRunHistory(r, exp!, "jithendar.com"), { db })).toMatchObject({ outcome: "recorded" });
    expect(await reuseBeforeDispatch(experimentReuseRequest(exp!, r, r.planDigest!, "jithendar.com")!, { db })).toMatchObject({ reuse: false, reason: "no signed evidence" });
  });

  it("a reuse hit applies nothing, completes naming the earlier evidence, and records no outcome or cost for it", async () => {
    stub(SWITCHES);
    const hit = { reuse: true as const, outcomeId: "11111111-1111-4111-8111-111111111111", evidenceId: "22222222-2222-4222-8222-222222222222", signedAt: new Date().toISOString() };
    const f = fake();
    const r = done(await runExperiment(LAB, EXP, f.deps({ reuse: async () => hit })));
    expect(f.calls).toMatchObject({ plan: 1, apply: 0, workload: 0, destroy: 0 });
    expect(r).toMatchObject({ phase: "completed", outcome: "succeeded", applyStartedAt: null, evidence: { reused: { outcomeId: hit.outcomeId, evidenceId: hit.evidenceId }, outcome: "succeeded" } });
    expect((await audits()).sort()).toEqual(["lab.experiment.run.claimed", "lab.experiment.run.completed", "lab.experiment.run.reused"]);
    expect((await db.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.experimentId, EXP)))[0]!.status).toBe("released");
    expect(await history()).toHaveLength(0);
    expect(await costLinks()).toHaveLength(0);
    // The approval was not used up by an apply; a second call finds the run.
    expect(await runExperiment(LAB, EXP, f.deps({ reuse: async () => hit }))).toMatchObject({ status: "duplicate", run: { id: r.id } });
  });

  it("a run handed to recovery is recorded as quarantined with an unknown cleanup time; recovery adds nothing", async () => {
    stub(SWITCHES);
    const f = fake({ destroyFails: 3 });
    const r = done(await runExperiment(LAB, EXP, f.deps()));
    expect(r.phase).toBe("cleanup_failed");
    expect(await history()).toEqual([expect.objectContaining({ run_id: r.id, outcome: "passed", session: "quarantined" })]);
    expect(await costLinks()).toEqual([expect.objectContaining({ runId: r.id, cleanupSeconds: null })]);
    await reconcile(LAB, accountId, { list: f.deps().inventory!.list, remove: f.deps().inventory!.remove }, { now: new Date(Date.parse(FUTURE) + 60_000) });
    expect(await recoverRuns(LAB, f.deps())).toEqual({ recovered: [], verified: [r.id], stillLeft: [] });
    expect(await history()).toHaveLength(1);
    expect(await costLinks()).toEqual([expect.objectContaining({ runId: r.id, cleanupSeconds: null })]);
  });
});
