import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { log } from "@/lib/log";
import { PostError } from "@/lib/posts";
import { recordLabCloudApplyCheck } from "@/lib/metrics";
import { ACTIVE_POLICY, evaluatePlan, limitsSchema, planDigest, type Evaluation, type InfraContext, type PolicyBundle, type Reason } from "./infra-policy";
import { cloudAudit } from "./cloud-audit";
import { killSwitchState } from "./control";
import { SANDBOX_REGISTRY, registryVerdict, type SandboxRegistry } from "./model";

/**
 * The apply gate (KAN-209, D-414): the last check immediately before `terraform apply` of a Lab experiment. It runs
 * every check again, on the plan about to be applied, and blocks on the first doubt: provisioning switched off; no
 * approval, or one that is not approved, expired, invalidated or already applied; another account, region or
 * experiment; an account no longer enabled or no longer an approved sandbox; a plan or source digest that differs from
 * the approved one (the plan changed after approval); another policy version; or a policy evaluation that denies. Any
 * exception (the policy engine down, the database unreadable) blocks too: it fails closed. Cleanup never passes here
 * (ownership.ts, D-415), so it keeps working while this gate blocks. Each check is audit-logged and counted.
 */

export type ApplyRequest = { approvalId: string; accountId: string; region: string; experimentId: string; plan: unknown; sourceDigest: string };
export type GateDeps = {
  policy?: PolicyBundle;
  registry?: SandboxRegistry;
  evaluate?: (plan: unknown, ctx: InfraContext, policy: PolicyBundle) => Evaluation;
  provisioning?: () => Promise<{ enabled: boolean; reason: string }>;
  now?: Date;
};
export type GateResult = { ok: true; approvalId: string } | { ok: false; reasons: Reason[] };

/**
 * Provisioning is on only when LAB_CLOUD_PROVISIONING=on (deploy-time, default off) AND the kill switch on the Lab page
 * is on (runtime, default off, D-415). A switch that cannot be read counts as off. Cleanup never asks this.
 */
export async function provisioningState(env: Record<string, string | undefined> = process.env, readSwitch: () => Promise<{ enabled: boolean; readable?: boolean }> = killSwitchState): Promise<{ enabled: boolean; reason: string }> {
  if (env.LAB_CLOUD_PROVISIONING !== "on") return { enabled: false, reason: "Provisioning is off (LAB_CLOUD_PROVISIONING is not on)." };
  const sw = await readSwitch().catch(() => ({ enabled: false, readable: false }));
  if (sw.readable === false) return { enabled: false, reason: "The provisioning kill switch could not be read: provisioning counts as off." };
  if (!sw.enabled) return { enabled: false, reason: "The provisioning kill switch is off (Settings → AI & SEO → Lab)." };
  return { enabled: true, reason: "on" };
}

async function check(req: ApplyRequest, deps: GateDeps): Promise<Reason[]> {
  const now = deps.now ?? new Date();
  const policy = deps.policy ?? ACTIVE_POLICY;
  const registry = deps.registry ?? SANDBOX_REGISTRY;
  const reasons: Reason[] = [];
  const no = (code: string, message: string) => reasons.push({ code, message });
  const prov = await (deps.provisioning ?? (() => provisioningState()))();
  if (!prov.enabled) no("provisioning_off", prov.reason);
  const db = await getDb();
  const [a] = await db.select().from(schema.labInfraApproval).where(eq(schema.labInfraApproval.id, req.approvalId));
  if (!a) {
    no("no_approval", "No approval with this id.");
    return reasons;
  }
  if (a.status !== "approved") no("not_approved", `The approval is ${a.status}.`);
  if (!a.expiresAt || a.expiresAt.getTime() <= now.getTime()) no("approval_expired", "The approval has expired: approve the plan again.");
  if (a.accountId !== req.accountId || a.region !== req.region || a.experimentId !== req.experimentId) no("target_changed", "The account, region or experiment differs from the approved one.");
  if (a.policyVersion !== policy.version) no("policy_changed", `Approved under ${a.policyVersion}; the active policy is ${policy.version}.`);
  if (a.sourceDigest !== req.sourceDigest) no("source_changed", "The source differs from the approved one.");
  const digest = planDigest(req.plan);
  if (a.planDigest !== digest) no("plan_changed", "The plan differs from the approved one: it changed after approval.");
  const [account] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, req.accountId));
  if (!account || account.status !== "enabled") no("account_not_enabled", "The account is not enabled.");
  else if (account.quarantinedAt) no("account_quarantined", `The account is quarantined: ${account.quarantineReason ?? "see the Lab page"}.`);
  else {
    const v = registryVerdict(registry, account);
    if (!v.ok) no(v.reason === "production_account" ? "production_target" : v.reason, v.detail);
    const evaluation = (deps.evaluate ?? evaluatePlan)(req.plan, {
      accountRef: account.accountRef,
      region: req.region,
      experimentId: req.experimentId,
      accountRegions: account.regions,
      limits: limitsSchema.parse(a.limits ?? {}),
      publicRoutes: a.publicRoutes ?? [],
      now,
      productionAccounts: registry.production.map((p) => p.accountRef),
    }, policy);
    if (evaluation.policyVersion !== a.policyVersion) no("policy_changed", "The evaluation ran under another policy version.");
    for (const r of evaluation.decision === "deny" ? evaluation.reasons : []) reasons.push(r);
  }
  // Spend (D-415): the experiment's cost must be reserved within its tenant's budget, and not stopped at a hard limit.
  const [res] = await db.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.experimentId, req.experimentId));
  if (!res || res.accountId !== req.accountId) no("no_reservation", "No spend reservation for this experiment on this account: reserve its estimated cost first.");
  else if (res.status !== "reserved") no("no_reservation", `The spend reservation is ${res.status}${res.reason ? `: ${res.reason}` : ""}.`);
  return reasons;
}

export async function checkBeforeApply(actor: { id?: string | null; label: string }, req: ApplyRequest, deps: GateDeps = {}): Promise<GateResult> {
  let reasons: Reason[];
  try {
    reasons = await check(req, deps);
  } catch (e) {
    reasons = [{ code: "gate_error", message: "The policy check could not run: the apply is blocked (fails closed)." }];
    log.error("lab cloud apply gate failed closed", { operation: "lab_cloud_apply_gate", outcome: "blocked", errorType: (e as Error)?.name ?? "Error" });
  }
  const ok = reasons.length === 0;
  recordLabCloudApplyCheck(ok ? "allowed" : "blocked", ok ? "" : reasons[0]!.code);
  try {
    await audit(actor, ok ? "lab.cloud.apply.allowed" : "lab.cloud.apply.blocked", req.approvalId, { experiment: req.experimentId, region: req.region, reasons: reasons.map((r) => r.code) }, { severity: ok ? "notice" : "warning" });
    await cloudAudit(actor, ok ? "apply.allowed" : "apply.blocked", req.experimentId, { approvalId: req.approvalId, region: req.region, reasons: reasons.map((r) => r.code) });
  } catch {
    if (ok) return { ok: false, reasons: [{ code: "gate_error", message: "The check could not be recorded: the apply is blocked (fails closed)." }] };
  }
  return ok ? { ok: true, approvalId: req.approvalId } : { ok: false, reasons };
}

/**
 * After a successful apply: the approval is used up (a second apply needs a new approval). Only an approval still
 * `approved` is marked, in one conditional update, so two applies racing on one approval cannot both use it.
 */
export async function markApplied(actor: { id?: string | null; label: string }, approvalId: string): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const used = await tx
      .update(schema.labInfraApproval)
      .set({ status: "applied", appliedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(schema.labInfraApproval.id, approvalId), eq(schema.labInfraApproval.status, "approved")))
      .returning({ id: schema.labInfraApproval.id });
    if (!used.length) throw new PostError("The approval is not approved any more: it was already used, expired or invalidated.", 409);
    await audit(actor, "lab.cloud.apply.done", approvalId, {}, { db: tx, severity: "notice" });
  });
}
