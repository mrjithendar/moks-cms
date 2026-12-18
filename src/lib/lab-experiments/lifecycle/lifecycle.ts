import { and, eq, inArray, lt, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { log } from "@/lib/log";
import { recordLabExperimentRun } from "@/lib/metrics";
import { PostError } from "@/lib/posts";
import { SeoApiError } from "@/lib/seo-intel/http";
import { checkBeforeApply, markApplied, provisioningState, type GateDeps } from "@/lib/lab-cloud/apply-gate";
import { issueCredentials, revokeExperiment, type BrokerDeps, type Issued, type IssueRequest, type Refused } from "@/lib/lab-cloud/broker";
import { cloudAudit, type Actor } from "@/lib/lab-cloud/cloud-audit";
import { planDigest } from "@/lib/lab-cloud/infra-policy";
import { labOwnership, EXPERIMENT_TAG } from "@/lib/lab-cloud/ownership";
import { notWiredInventory, quarantineAccount, recordApplied, type CloudInventoryAdapter, type CloudResource } from "@/lib/lab-cloud/reconciler";
import { HARD_LIMITS, releaseReservation } from "@/lib/lab-cloud/spend";
import type { TemporaryCredentials } from "@/lib/lab-cloud/sts";
import type { ReuseDecision, ReuseRequest } from "@/lib/lab-learning/reuse";
import { labRunFinished, reuseBeforeDispatch, siteHost, type FinishedReport, type FinishedRun } from "@/lib/lab/run-lifecycle";
import { experimentReuseRequest, experimentRunHistory } from "./history";
import { stateBackend, type StateBackend } from "./state";

/**
 * The trusted Terraform lifecycle of a Lab cloud experiment (KAN-213, D-418): apply, run the approved workload, persist
 * evidence, destroy, and verify by an independent inventory that nothing is left. Its order of business is cleanup:
 *
 * - Before anything is created: the Lab must be available (otherwise the run waits queued and the owner is alerted);
 *   the account must be enabled, not quarantined and free of unresolved resources; the experiment's generate stage must
 *   have succeeded for the approved source; then the broker issues a session and the identity it returns must be the
 *   sandbox account; the apply gate (Phase 30) rechecks the plan digest, approval, expiry and spend reservation; and the
 *   approval is used up (one conditional update) before `terraform apply`, so two workers can never both apply it.
 * - Each run has its own encrypted remote state object and lock (state.ts) and its own row (lab_experiment_run): a
 *   duplicate execution finds the existing run; a run whose worker stopped renewing its lease is taken over and goes
 *   straight to cleanup, never to a second apply.
 * - Resources are recorded as apply reports them (lab_cloud_resource), but cleanup never trusts that record alone:
 *   after destroy the provider inventory is listed again and filtered by the experiment's tag. Anything left is handed
 *   to the Phase 31 recovery (delete_failed, account quarantined, owner alerted) and the run reads cleanup_failed, which
 *   blocks completion and any further provisioning on that account until the reconciler has removed it.
 * - Destroy always starts, whatever happened before it: success, failure, timeout, cancellation, partial apply or a
 *   crash. It never waits for Git, media or publication: evidence is saved first, publication is a later stage.
 *
 * Terraform itself and the cloud inventory are adapters. The defaults are not wired and refuse (fail closed): until a
 * real runner is configured on linux-lab (an owner's decision, D-418), nothing is ever applied.
 *
 * KAN-218/219 (D-446): once the plan is known and before anything is applied, the evidence reuse gate is asked
 * (`reuseBeforeDispatch`; off by default, fails closed). When an earlier run's signed evidence may stand in, nothing is
 * applied and the run completes with that evidence named. Every run that ends (cleanup done or handed to recovery)
 * reports its outcome to the execution history and links itself for cost (`labRunFinished`, history.ts); that report
 * never fails, delays or changes the run.
 */

export const RUN_PHASES = ["claimed", "applying", "running", "destroying", "verifying", "completed", "cleanup_failed"] as const;
export type RunPhase = (typeof RUN_PHASES)[number];
export const RUN_OUTCOMES = ["succeeded", "failed", "timeout", "cancelled", "partial_apply", "crashed"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];
const OPEN: RunPhase[] = ["claimed", "applying", "running", "destroying", "verifying"];

export type RunContext = { runId: string; experimentId: string; accountRef: string; region: string; backend: StateBackend; credentials: TemporaryCredentials };
export type WorkloadResult = { ok: boolean; evidence: Record<string, unknown>; detail?: string };
/** Terraform and the workload, on linux-lab. Every call is scoped to one run's state key and session. */
export interface TerraformRunner {
  plan(ctx: RunContext): Promise<unknown>;
  /** Reports each resource as it is created; may throw part way (a partial apply). */
  apply(ctx: RunContext, onResource: (r: CloudResource) => Promise<void>): Promise<void>;
  workload(ctx: RunContext, signal: AbortSignal): Promise<WorkloadResult>;
  destroy(ctx: RunContext): Promise<void>;
}
export const notWiredRunner: TerraformRunner = {
  async plan() {
    throw new Error("No Terraform runner is wired (D-418): requires the owner to configure the Lab runner on linux-lab.");
  },
  async apply() {
    throw new Error("No Terraform runner is wired (D-418).");
  },
  async workload() {
    throw new Error("No Terraform runner is wired (D-418).");
  },
  async destroy() {
    throw new Error("No Terraform runner is wired (D-418).");
  },
};

export type LifecycleDeps = {
  runner?: TerraformRunner;
  inventory?: CloudInventoryAdapter;
  labTarget?: () => Promise<{ state: string; detail: string }>;
  notify?: (subject: string, text: string) => Promise<boolean>;
  issue?: (actor: Actor, req: IssueRequest) => Promise<Issued | Refused>;
  broker?: BrokerDeps;
  gate?: GateDeps;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  workerId?: string;
  leaseSeconds?: number;
  /** How often a worker renews the lease of the run it holds (default: a third of the lease). */
  leaseRenewMs?: number;
  workloadTimeoutMs?: number;
  cancelPollMs?: number;
  destroyAttempts?: number;
  /** KAN-218: the evidence reuse gate asked before apply (default: reuseBeforeDispatch with the runtime switches). */
  reuse?: (req: ReuseRequest) => Promise<ReuseDecision>;
  /** KAN-218/219: where a finished run is reported (default: labRunFinished with the runtime switches). */
  finished?: (run: FinishedRun, by: string) => Promise<FinishedReport>;
  /** This site's host for the history (default: SITE_URL's host). */
  site?: string;
};

export type InventoryEntry = { id: string; type: string; region: string; experiment: string | null; ownership: "verified" | "partial" | "foreign" };
type Run = typeof schema.labExperimentRun.$inferSelect;
export type RunResult =
  | { status: "waiting"; reason: string; detail: string; notified: boolean }
  | { status: "duplicate"; run: Run }
  | { status: "done"; run: Run }
  /** This worker lost the run to another (its lease was taken over): it stopped, and the other worker cleans up. */
  | { status: "lost"; run: Run };

const sanitise = (rs: CloudResource[]): InventoryEntry[] =>
  rs
    .map((r) => {
      const o = labOwnership(r.tags);
      return { id: r.id, type: r.type, region: r.region, experiment: r.tags?.[EXPERIMENT_TAG] ?? null, ownership: o.verdict };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
const ofExperiment = (rs: CloudResource[], experimentId: string) => rs.filter((r) => r.tags?.[EXPERIMENT_TAG] === experimentId);
const msg = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 500);

function defaults(d: LifecycleDeps) {
  return {
    runner: d.runner ?? notWiredRunner,
    inventory: d.inventory ?? notWiredInventory,
    now: d.now ?? (() => new Date()),
    workerId: d.workerId ?? `cms-${process.pid}`,
    leaseMs: (d.leaseSeconds ?? 300) * 1000,
    leaseRenewMs: Math.max(10, d.leaseRenewMs ?? ((d.leaseSeconds ?? 300) * 1000) / 3),
    workloadTimeoutMs: d.workloadTimeoutMs ?? HARD_LIMITS.maxRuntimeSeconds * 1000,
    cancelPollMs: d.cancelPollMs ?? 5000,
    destroyAttempts: Math.max(1, d.destroyAttempts ?? 3),
    reuse: d.reuse ?? ((req: ReuseRequest) => reuseBeforeDispatch(req, { env: d.env })),
    finished: d.finished ?? ((run: FinishedRun, by: string) => labRunFinished(run, { env: d.env, by })),
    site: d.site ?? siteHost(d.env ?? process.env),
    issue: d.issue ?? ((actor: Actor, req: IssueRequest) => issueCredentials(actor, req, d.broker ?? {})),
    notify: d.notify ?? (async (s: string, t: string) => (await import("@/lib/seo-intel/notify")).sendSeoAlert(s, t)),
    labTarget:
      d.labTarget ??
      (async () => {
        const { liveProbeDeps } = await import("@/lib/lab-experiments/probes-live");
        return liveProbeDeps().labTarget();
      }),
  };
}
type D = ReturnType<typeof defaults>;

/** The run was taken over by another worker: this one stops writing to it (KAN-188 finding 10). */
class LeaseLost extends Error {}

/** Writes the run only while `owner` still holds its lease; otherwise LeaseLost (another worker took it over). */
async function setRun(id: string, values: Partial<typeof schema.labExperimentRun.$inferInsert>, now: Date, owner: string): Promise<Run> {
  const db = await getDb();
  const [r] = await db
    .update(schema.labExperimentRun)
    .set({ ...values, updatedAt: now })
    .where(and(eq(schema.labExperimentRun.id, id), eq(schema.labExperimentRun.leaseOwner, owner)))
    .returning();
  if (!r) throw new LeaseLost(`Run ${id} is no longer held by ${owner}: another worker took it over.`);
  return r;
}

/**
 * Renews the run's lease on a timer for as long as this worker works on it, so a long plan, apply or destroy never lets
 * it expire and Recover never takes over a live run (KAN-188 finding 10). Only the holder renews.
 */
async function withLease<T>(runId: string, d: D, work: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => {
    void (async () => {
      const db = await getDb();
      await db
        .update(schema.labExperimentRun)
        .set({ leaseExpiresAt: new Date(d.now().getTime() + d.leaseMs) })
        .where(and(eq(schema.labExperimentRun.id, runId), eq(schema.labExperimentRun.leaseOwner, d.workerId)));
    })().catch(() => undefined); // a missed renewal is retried; the lease outlives several
  }, d.leaseRenewMs);
  timer.unref?.();
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

const currentRun = async (id: string): Promise<Run> => (await (await getDb()).select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.id, id)))[0]!;

/** Why a new run may not start on this account now (null: it may). Cleanup never asks this. */
async function accountBlock(accountId: string): Promise<string | null> {
  const db = await getDb();
  const [a] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, accountId));
  if (!a || a.status !== "enabled") return "The sandbox account is not enabled.";
  if (a.quarantinedAt) return `The sandbox account is quarantined: ${a.quarantineReason ?? "see the Lab page"}.`;
  const [u] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.labCloudResource)
    .where(and(eq(schema.labCloudResource.accountId, accountId), inArray(schema.labCloudResource.state, ["quarantined", "unknown", "delete_failed"])));
  if (Number(u?.n ?? 0) > 0) return `The sandbox account has ${u!.n} unresolved Lab resource(s): the reconciler must remove them first.`;
  const [o] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.labExperimentRun).where(and(eq(schema.labExperimentRun.accountId, accountId), eq(schema.labExperimentRun.phase, "cleanup_failed")));
  if (Number(o?.n ?? 0) > 0) return "An earlier run on this account is not verified clean.";
  return null;
}

/**
 * Run one approved experiment end to end (or join or recover its run). Returns `waiting` without creating anything when
 * the Lab or the account cannot take it now; `duplicate` when another worker holds a live run; `done` with the final
 * run row otherwise (completed, or cleanup_failed with the resources handed to recovery).
 */
export async function runExperiment(actor: Actor, experimentId: string, deps: LifecycleDeps = {}): Promise<RunResult> {
  const d = defaults(deps);
  const db = await getDb();
  const now = d.now();
  const [exp] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, experimentId));
  if (!exp) throw new PostError("No such experiment.", 404);

  // A run that already exists for this experiment: finished, live elsewhere, or abandoned (take it over: cleanup only).
  const [open] = await db.select().from(schema.labExperimentRun).where(and(eq(schema.labExperimentRun.experimentId, experimentId), inArray(schema.labExperimentRun.phase, OPEN)));
  if (open) {
    if (open.leaseOwner !== d.workerId && open.leaseExpiresAt.getTime() > now.getTime()) return { status: "duplicate", run: open };
    const taken = await takeOver(actor, open, d);
    if (!taken) return { status: "duplicate", run: (await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.id, open.id)))[0]! };
    try {
      return { status: "done", run: await withLease(taken.id, d, () => cleanup(actor, taken, d, open.outcome ? (open.outcome as RunOutcome) : "crashed", null)) };
    } catch (e) {
      if (e instanceof LeaseLost) return { status: "lost", run: await currentRun(taken.id) };
      throw e;
    }
  }

  if (d.runner === notWiredRunner) throw new SeoApiError("No Terraform runner is wired (D-418): the owner has to configure the Lab runner on linux-lab first. Nothing was created.", 503, "not_wired");
  const prov = await (deps.gate?.provisioning ?? (() => provisioningState(deps.env ?? process.env)))();
  if (!prov.enabled) throw new PostError(`${prov.reason} Nothing was created.`, 409);
  if (exp.status !== "queued" || !exp.approvedDigest) throw new PostError(`The experiment is ${exp.status}: only a queued experiment runs.`, 409);
  if (exp.deadline.getTime() <= now.getTime()) throw new PostError("The experiment's deadline has passed: plan it again.", 409);
  if (!exp.accountId) throw new PostError("The experiment has no sandbox account.", 409);
  const [gen] = await db
    .select()
    .from(schema.labExperimentStage)
    .where(and(eq(schema.labExperimentStage.experimentId, experimentId), eq(schema.labExperimentStage.stage, "generate"), eq(schema.labExperimentStage.specDigest, exp.approvedDigest)));
  const source = gen?.status === "succeeded" ? String((gen.detail as { current?: unknown }).current ?? "") : "";
  if (!/^[0-9a-f]{64}$/.test(source)) throw new PostError("The experiment's source has not been generated and validated for the approved specification.", 409);
  // The approval is "applied" once a run has started on it: look up runs for both states so a repeat is a duplicate.
  const approvals = await db
    .select()
    .from(schema.labInfraApproval)
    .where(and(eq(schema.labInfraApproval.experimentId, experimentId), inArray(schema.labInfraApproval.status, ["approved", "applied"]), eq(schema.labInfraApproval.sourceDigest, source)));
  if (approvals.length) {
    const [done] = await db
      .select()
      .from(schema.labExperimentRun)
      .where(and(eq(schema.labExperimentRun.experimentId, experimentId), inArray(schema.labExperimentRun.approvalId, approvals.map((a) => a.id))));
    if (done) return { status: "duplicate", run: done };
  }
  const approval = approvals.find((a) => a.status === "approved");
  if (!approval) throw new PostError("No approved plan for the current source: submit the plan and have it approved.", 409);

  // Lab workloads run only on linux-lab: if it cannot take the run, wait queued and tell the owner.
  const target = await d.labTarget().catch((e) => ({ state: "unknown", detail: msg(e) }));
  if (target.state !== "ready") return waiting(actor, exp, "lab_unavailable", `The Lab (linux-lab) is ${target.state}: ${target.detail}`, d);
  const blocked = await accountBlock(exp.accountId);
  if (blocked) return waiting(actor, exp, "account_blocked", blocked, d);

  const [account] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, exp.accountId));
  const backend = stateBackend({ accountRef: account!.accountRef, region: approval.region, experimentId }, deps.env ?? process.env);
  let run: Run;
  try {
    const inserted = await db
      .insert(schema.labExperimentRun)
      .values({
        experimentId,
        accountId: exp.accountId,
        approvalId: approval.id,
        region: approval.region,
        sourceDigest: source,
        stateBucket: backend.bucket,
        stateKey: backend.key,
        phase: "claimed",
        leaseOwner: d.workerId,
        leaseExpiresAt: new Date(now.getTime() + d.leaseMs),
        startedAt: now,
        createdBy: actor.label,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();
    if (!inserted.length) {
      const [other] = await db.select().from(schema.labExperimentRun).where(and(eq(schema.labExperimentRun.experimentId, experimentId), eq(schema.labExperimentRun.approvalId, approval.id)));
      return { status: "duplicate", run: other! };
    }
    run = inserted[0]!;
  } catch {
    // The one-open-run index: another approval of this experiment is running right now.
    const [other] = await db.select().from(schema.labExperimentRun).where(and(eq(schema.labExperimentRun.experimentId, experimentId), inArray(schema.labExperimentRun.phase, OPEN)));
    if (other) return { status: "duplicate", run: other };
    throw new PostError("The run could not be claimed.", 409);
  }
  recordLabExperimentRun("claimed");
  await audit(actor, "lab.experiment.run.claimed", experimentId, { run: run.id, approval: approval.id, state: backend.key }, { severity: "notice" });

  const accountId = exp.accountId;
  return withLease(run.id, d, async (): Promise<RunResult> => {
    let outcome: RunOutcome = "failed";
    let error: string | null = null;
    let applied = 0;
    try {
      // Recheck the sandbox identity: the session the broker issues must be the sandbox account itself.
      const issued = await d.issue(actor, { accountId: accountId, experimentId, tenant: account!.scope, region: approval.region });
      if (!issued.ok) throw new StepError(`The broker refused a session: ${issued.reason}.`);
      if (issued.identity.account !== account!.accountRef) throw new StepError("The session's identity is not the sandbox account: nothing is applied.");
      const ctx: RunContext = { runId: run.id, experimentId, accountRef: account!.accountRef, region: approval.region, backend, credentials: issued.credentials };

      run = await setRun(run.id, { phase: "applying" }, d.now(), d.workerId);
      const plan = await d.runner.plan(ctx);
      const pd = planDigest(plan);
      const gate = await checkBeforeApply(actor, { approvalId: approval.id, accountId: accountId, region: approval.region, experimentId, plan, sourceDigest: source }, { ...deps.gate, now: deps.gate?.now ?? d.now() });
      if (!gate.ok) throw new StepError(`The apply gate blocked the run: ${gate.reasons.map((r) => r.code).join(", ")}.`);
      // KAN-218 (D-446): may an earlier run's signed evidence stand in? Only on an exact, fresh, countersigned match.
      const reused = await askReuse(exp, run, pd, d);
      if (reused) {
        outcome = "succeeded";
        run = await setRun(run.id, { planDigest: pd, evidence: { reused, outcome, recordedAt: d.now().toISOString() } }, d.now(), d.workerId);
        await audit(actor, "lab.experiment.run.reused", experimentId, { run: run.id, outcome: reused.outcomeId, evidence: reused.evidenceId }, { severity: "notice" });
      } else {
        const before = await d.inventory.list({ accountRef: account!.accountRef, regions: account!.regions ?? [] });
        run = await setRun(run.id, { planDigest: pd, inventoryBefore: sanitise(before) }, d.now(), d.workerId);
        if (ofExperiment(before, experimentId).length) throw new StepError("Resources of this experiment already exist in the account: nothing is applied; they are handed to cleanup.");

        await markApplied(actor, approval.id); // used up before apply: a racing worker cannot apply it again
        run = await setRun(run.id, { applyStartedAt: d.now() }, d.now(), d.workerId);
        try {
          await d.runner.apply(ctx, async (r) => {
            applied += 1;
            await recordApplied(actor, accountId, experimentId, [r]);
          });
        } catch (e) {
          outcome = applied > 0 ? "partial_apply" : "failed";
          throw new StepError(`Apply failed${applied ? ` after ${applied} resource(s)` : ""}: ${msg(e)}`);
        }
        run = await setRun(run.id, { appliedAt: d.now(), phase: "running", workloadStartedAt: d.now() }, d.now(), d.workerId);
        await cloudAudit(actor, "run.applied", experimentId, { run: run.id, resources: applied });

        const result = await workload(run, ctx, exp.deadline, d);
        outcome = result.outcome;
        error = result.error;
        run = await setRun(run.id, { workloadEndedAt: d.now() }, d.now(), d.workerId);
        // Evidence is persisted before destroy; a failure to persist it never holds cleanup back.
        try {
          run = await setRun(run.id, { evidence: { ...result.evidence, outcome, recordedAt: d.now().toISOString() } }, d.now(), d.workerId);
        } catch (e) {
          error = `${error ? `${error} ` : ""}Evidence could not be saved: ${msg(e)}`;
        }
      }
    } catch (e) {
      if (e instanceof LeaseLost) return { status: "lost", run: await currentRun(run.id) };
      error = msg(e);
      if (!(e instanceof StepError)) log.error("lab experiment run failed", { operation: "lab_experiment_run", outcome: "error", errorType: (e as Error)?.name ?? "Error" });
    }
    try {
      return { status: "done", run: await cleanup(actor, run, d, outcome, error) };
    } catch (e) {
      if (e instanceof LeaseLost) return { status: "lost", run: await currentRun(run.id) };
      throw e;
    }
  });
}

class StepError extends Error {}

async function workload(run: Run, ctx: RunContext, deadline: Date, d: D): Promise<{ outcome: RunOutcome; error: string | null; evidence: Record<string, unknown> }> {
  const db = await getDb();
  const budget = Math.max(0, Math.min(d.workloadTimeoutMs, HARD_LIMITS.maxRuntimeSeconds * 1000, deadline.getTime() - d.now().getTime()));
  const ac = new AbortController();
  let why: "timeout" | "cancelled" | null = null;
  const timer = setTimeout(() => {
    why = "timeout";
    ac.abort();
  }, budget);
  const poll = setInterval(async () => {
    try {
      const [r] = await db.select({ c: schema.labExperimentRun.cancelRequestedAt }).from(schema.labExperimentRun).where(eq(schema.labExperimentRun.id, run.id));
      if (r?.c) {
        why ??= "cancelled";
        ac.abort();
        return;
      }
      await db
        .update(schema.labExperimentRun)
        .set({ leaseExpiresAt: new Date(d.now().getTime() + d.leaseMs) })
        .where(and(eq(schema.labExperimentRun.id, run.id), eq(schema.labExperimentRun.leaseOwner, d.workerId)));
    } catch {
      // a missed poll is retried; the lease outlives several polls
    }
  }, d.cancelPollMs);
  const stopped = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  try {
    const r = await Promise.race([d.runner.workload(ctx, ac.signal), stopped]);
    return { outcome: r.ok ? "succeeded" : "failed", error: r.ok ? null : (r.detail ?? "The workload reported a failure."), evidence: r.evidence ?? {} };
  } catch (e) {
    if (why) return { outcome: why, error: why === "timeout" ? `The workload ran past its limit (${Math.round(budget / 1000)}s).` : "Cancelled by an operator.", evidence: {} };
    return { outcome: "failed", error: `The workload failed: ${msg(e)}`, evidence: {} };
  } finally {
    clearTimeout(timer);
    clearInterval(poll);
  }
}

/** Take over an abandoned run (its worker stopped renewing the lease): one conditional update, so one worker wins. */
async function takeOver(actor: Actor, run: Run, d: D): Promise<Run | null> {
  const db = await getDb();
  const now = d.now();
  const [r] = await db
    .update(schema.labExperimentRun)
    .set({ leaseOwner: d.workerId, leaseExpiresAt: new Date(now.getTime() + d.leaseMs), takeovers: sql`${schema.labExperimentRun.takeovers} + 1`, updatedAt: now })
    .where(and(eq(schema.labExperimentRun.id, run.id), eq(schema.labExperimentRun.leaseOwner, run.leaseOwner), eq(schema.labExperimentRun.leaseExpiresAt, run.leaseExpiresAt), inArray(schema.labExperimentRun.phase, OPEN)))
    .returning();
  if (!r) return null;
  await audit(actor, "lab.experiment.run.takeover", run.experimentId, { run: run.id, from: run.leaseOwner, phase: run.phase }, { severity: "warning" });
  return r;
}

/**
 * Destroy (always) and verify (independently). Idempotent: run again on a run that is already destroyed, it destroys
 * nothing new and only verifies again. Scoped: destroy uses the run's own state key and session; verification and the
 * handoff look only at resources tagged with this experiment.
 */
async function cleanup(actor: Actor, run: Run, d: D, outcome: RunOutcome, error: string | null): Promise<Run> {
  const db = await getDb();
  const [account] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, run.accountId));
  const ref = { accountRef: account!.accountRef, regions: account!.regions ?? [] };
  const notes: string[] = error ? [error] : [];
  if (run.applyStartedAt) {
    run = await setRun(run.id, { phase: "destroying", destroyStartedAt: run.destroyStartedAt ?? d.now(), outcome }, d.now(), d.workerId);
    // A fresh session for destroy: the apply session may have expired or belonged to a crashed worker.
    // A cleanup session (D-441): destroy must still run after a hard-limit stop revoked the experiment or the account was
    // quarantined; that session can only read and delete the experiment's own resources.
    const issued = await d.issue(actor, { accountId: run.accountId, experimentId: run.experimentId, tenant: account!.scope, region: run.region, purpose: "cleanup" }).catch((e) => ({ ok: false as const, reason: "sts_error" as const, detail: msg(e) }));
    if (!issued.ok) notes.push(`Destroy skipped: no session (${issued.reason}); the recovery's cleanup role removes what is left.`);
    else {
      const ctx: RunContext = { runId: run.id, experimentId: run.experimentId, accountRef: ref.accountRef, region: run.region, backend: { bucket: run.stateBucket, key: run.stateKey, region: run.region, encrypt: true, use_lockfile: true }, credentials: issued.credentials };
      for (let i = 1; i <= d.destroyAttempts; i++) {
        run = await setRun(run.id, { destroyAttempts: run.destroyAttempts + 1 }, d.now(), d.workerId);
        try {
          await d.runner.destroy(ctx);
          run = await setRun(run.id, { destroyedAt: d.now() }, d.now(), d.workerId);
          break;
        } catch (e) {
          if (i === d.destroyAttempts) notes.push(`Destroy failed ${run.destroyAttempts} time(s): ${msg(e)}`);
        }
      }
    }
  } else run = await setRun(run.id, { outcome }, d.now(), d.workerId);

  // Verify by the provider's own inventory, not by state or by what apply reported.
  run = await setRun(run.id, { phase: "verifying" }, d.now(), d.workerId);
  let left: CloudResource[] | null = null;
  try {
    left = ofExperiment(await d.inventory.list(ref), run.experimentId);
  } catch (e) {
    notes.push(`The inventory could not be listed, so cleanup is not verified: ${msg(e)}`);
  }
  if (!left && !run.applyStartedAt) left = []; // nothing was applied by this run, and the inventory is not readable: nothing to hand over
  const now = d.now();
  if (left && left.length === 0) {
    await db
      .update(schema.labCloudResource)
      .set({ state: "deleted", deletedAt: now, note: `Destroyed by run ${run.id}; verified absent.` })
      .where(and(eq(schema.labCloudResource.accountId, run.accountId), eq(schema.labCloudResource.experimentId, run.experimentId), inArray(schema.labCloudResource.state, ["active", "delete_failed"])));
    await releaseReservation(actor, run.experimentId, now);
    run = await setRun(run.id, { phase: "completed", verifiedAt: now, inventoryAfter: [], error: notes.join(" ") || null }, now, d.workerId);
    await revokeExperiment(actor, run.experimentId, "Run finished and verified clean (D-418).").catch(() => undefined);
    recordLabExperimentRun("completed");
    await cloudAudit(actor, "run.verified_clean", run.experimentId, { run: run.id, outcome });
    await audit(actor, "lab.experiment.run.completed", run.experimentId, { run: run.id, outcome, destroyAttempts: run.destroyAttempts }, { severity: "notice" });
    await reportFinished(actor, run, d);
    return run;
  }

  // Something is left (or nothing could be verified): hand it to recovery, block the account, tell the owner.
  for (const r of left ?? []) {
    const o = labOwnership(r.tags);
    const values = { type: r.type, region: r.region, experimentId: run.experimentId, tags: r.tags, ownership: o.verdict === "verified" ? "verified" : "partial", expiresAt: o.expiresAt, state: "delete_failed", lastSeenAt: now, note: `Left after run ${run.id}: handed to recovery (D-415 reconciler).` };
    await db
      .insert(schema.labCloudResource)
      .values({ accountId: run.accountId, providerId: r.id, source: "apply", ...values })
      .onConflictDoUpdate({ target: [schema.labCloudResource.accountId, schema.labCloudResource.providerId], set: values });
  }
  const reason = left ? `Run ${run.id} of ${run.experimentId} left ${left.length} resource(s) after destroy.` : `Run ${run.id} of ${run.experimentId} could not verify its cleanup.`;
  if (!account!.quarantinedAt) await quarantineAccount(actor, run.accountId, `${reason} No new apply until the reconciler has removed them.`);
  run = await setRun(run.id, { phase: "cleanup_failed", inventoryAfter: left ? sanitise(left) : null, error: notes.join(" ") || reason }, now, d.workerId);
  await revokeExperiment(actor, run.experimentId, "Run ended with resources left: handed to recovery (D-418).").catch(() => undefined);
  recordLabExperimentRun("cleanup_failed");
  await cloudAudit(actor, "run.cleanup_failed", run.experimentId, { run: run.id, outcome, left: (left ?? []).map((r) => r.id) });
  await audit(actor, "lab.experiment.run.cleanup_failed", run.experimentId, { run: run.id, outcome, left: left?.length ?? null }, { severity: "critical" });
  const [exp] = await db.select({ owner: schema.labExperiment.teardownOwner }).from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, run.experimentId));
  await d
    .notify(
      `Lab experiment ${run.experimentId}: cleanup not verified`,
      `${reason}\nTeardown owner: ${exp?.owner ?? "unknown"}.\nThe account is quarantined: no new apply there until the reconciler (Settings → AI & SEO → Lab) has removed what is left and an admin lifts the quarantine.\nLeft: ${(left ?? []).map((r) => `${r.type} ${r.id}`).join(", ") || "unknown (inventory not readable)"}.`,
    )
    .catch(() => false);
  await reportFinished(actor, run, d);
  return run;
}

/** KAN-218 (D-446): the reuse gate's answer for this run, or null (run it). Never throws: an error runs the run. */
async function askReuse(exp: typeof schema.labExperiment.$inferSelect, run: Run, plan: string, d: D): Promise<{ outcomeId: string; evidenceId: string; signedAt: string } | null> {
  const req = experimentReuseRequest(exp, run, plan, d.site);
  if (!req) return null;
  const decision = await d.reuse(req).catch(() => ({ reuse: false as const, reason: "no earlier run" as const }));
  return decision.reuse ? { outcomeId: decision.outcomeId, evidenceId: decision.evidenceId, signedAt: decision.signedAt } : null;
}

/**
 * KAN-218/219 (D-446): report a run that ended (completed or handed to recovery) to the execution history and the cost
 * ledger. Idempotent per run; any error is logged and never reaches the run.
 */
async function reportFinished(actor: Actor, run: Run, d: D): Promise<void> {
  try {
    const db = await getDb();
    const [exp] = await db.select().from(schema.labExperiment).where(eq(schema.labExperiment.experimentId, run.experimentId));
    if (!exp) return;
    await d.finished(experimentRunHistory(run, exp, d.site), actor.label);
  } catch (e) {
    log.warn("lab experiment run not reported to the history", { event: "lab_run_history_skipped", operation: "lab_experiment_run_finished", outcome: "error", errorType: (e as Error)?.name ?? "Error" });
  }
}

async function waiting(actor: Actor, exp: typeof schema.labExperiment.$inferSelect, reason: string, detail: string, d: D): Promise<RunResult> {
  const db = await getDb();
  const now = d.now();
  // One alert per reason and day, kept on the experiment's provision stage row (the queue entry for the run).
  const key = `${exp.experimentId}:${exp.approvedDigest}:provision`;
  await db
    .insert(schema.labExperimentStage)
    .values({ experimentId: exp.experimentId, stage: "provision", specDigest: exp.approvedDigest!, idempotencyKey: key, status: "queued", detail: {}, createdBy: actor.id ?? null, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: schema.labExperimentStage.idempotencyKey });
  const [stage] = await db.select().from(schema.labExperimentStage).where(eq(schema.labExperimentStage.idempotencyKey, key));
  const prev = stage!.detail as { waiting?: string; alertedAt?: string };
  const due = prev.waiting !== reason || !prev.alertedAt || now.getTime() - Date.parse(prev.alertedAt) >= 24 * 3600_000;
  let notified = false;
  if (due) notified = await d.notify(`Lab experiment ${exp.experimentId} is waiting`, `${detail}\nNothing was created. The run starts when this clears (resume the experiment). Teardown owner: ${exp.teardownOwner}.`).catch(() => false);
  await db
    .update(schema.labExperimentStage)
    .set({ detail: { ...prev, waiting: reason, reason: detail, since: prev.waiting === reason ? (stage!.detail as { since?: string }).since : now.toISOString(), alertedAt: notified ? now.toISOString() : prev.alertedAt }, updatedAt: now })
    .where(eq(schema.labExperimentStage.id, stage!.id));
  recordLabExperimentRun("waiting");
  return { status: "waiting", reason, detail, notified };
}

/** Ask a running run to stop: the workload is aborted at the next poll and destroy starts. */
export async function requestCancel(actor: Actor, runId: string, now = new Date()): Promise<Run> {
  const db = await getDb();
  const [r] = await db
    .update(schema.labExperimentRun)
    .set({ cancelRequestedAt: now, cancelRequestedBy: actor.label, updatedAt: now })
    .where(and(eq(schema.labExperimentRun.id, runId), inArray(schema.labExperimentRun.phase, OPEN)))
    .returning();
  if (!r) throw new PostError("No open run with this id.", 404);
  await audit(actor, "lab.experiment.run.cancel", r.experimentId, { run: runId }, { severity: "notice" });
  return r;
}

/**
 * Recovery of runs whose worker crashed: every open run whose lease expired is taken over and cleaned up; every run that
 * failed cleanup is verified again (once the reconciler has removed what was left, it completes). Safe to run often.
 */
export async function recoverRuns(actor: Actor, deps: LifecycleDeps = {}): Promise<{ recovered: string[]; verified: string[]; stillLeft: string[] }> {
  const d = defaults(deps);
  const db = await getDb();
  const out = { recovered: [] as string[], verified: [] as string[], stillLeft: [] as string[] };
  const stale = await db.select().from(schema.labExperimentRun).where(and(inArray(schema.labExperimentRun.phase, OPEN), lt(schema.labExperimentRun.leaseExpiresAt, d.now())));
  for (const r of stale) {
    const taken = await takeOver(actor, r, d);
    if (!taken) continue;
    let done: Run;
    try {
      done = await withLease(taken.id, d, () => cleanup(actor, taken, d, (r.outcome as RunOutcome | null) ?? "crashed", r.error));
    } catch (e) {
      if (e instanceof LeaseLost) continue; // yet another worker took it over: it cleans up
      throw e;
    }
    (done.phase === "completed" ? out.recovered : out.stillLeft).push(r.id);
  }
  for (const r of await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.phase, "cleanup_failed"))) {
    const done = await reverify(actor, r, d);
    (done.phase === "completed" ? out.verified : out.stillLeft).push(r.id);
  }
  return out;
}

async function reverify(actor: Actor, run: Run, d: D): Promise<Run> {
  const db = await getDb();
  const [account] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, run.accountId));
  let left: CloudResource[];
  try {
    left = ofExperiment(await d.inventory.list({ accountRef: account!.accountRef, regions: account!.regions ?? [] }), run.experimentId);
  } catch {
    return run;
  }
  if (left.length) return run;
  const now = d.now();
  const [r] = await db
    .update(schema.labExperimentRun)
    .set({ phase: "completed", verifiedAt: now, inventoryAfter: [], outcome: run.outcome ?? "failed", updatedAt: now })
    .where(and(eq(schema.labExperimentRun.id, run.id), eq(schema.labExperimentRun.phase, "cleanup_failed")))
    .returning();
  if (!r) return run;
  await releaseReservation(actor, run.experimentId, now);
  recordLabExperimentRun("completed");
  await cloudAudit(actor, "run.verified_clean", run.experimentId, { run: run.id, after: "recovery" });
  await audit(actor, "lab.experiment.run.completed", run.experimentId, { run: run.id, outcome: r.outcome, after: "recovery" }, { severity: "notice" });
  return r;
}

export async function listRuns(experimentId?: string): Promise<Run[]> {
  const db = await getDb();
  const q = db.select().from(schema.labExperimentRun);
  return experimentId ? q.where(eq(schema.labExperimentRun.experimentId, experimentId)) : q.where(notInArray(schema.labExperimentRun.phase, ["completed"]));
}
