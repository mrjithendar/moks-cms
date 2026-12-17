import toolSnapshot from "./lab-tools.snapshot.json";
import { digestOf, type ExperimentSpec } from "./spec";

/**
 * Prerequisite probes for a cloud experiment (KAN-211, D-416). Every probe only reads: the Lab tool catalogue, the Lab
 * worker's state, the sandbox account record (Phase 29), a service quota, whether the permissions boundary the
 * experiment's execution role needs exists, the tenant's budget (Phase 31) and the region. Nothing is created,
 * attached, raised or reserved here, and no remedy is ever applied automatically: each missing prerequisite becomes a
 * reason with a specific remedy for the owner, who fixes it and resumes.
 *
 * Tools come only through Phase 21 (D-407): a tool in the pinned, approved catalogue (lab_tools.toml, copied in
 * lab-tools.snapshot.json) ships in the Lab image and is installed from the tool cache; any other tool is missing and
 * has to be added to that catalogue with its checksums in a reviewed pull request. Nothing else is ever installed.
 */

export const REASON_CODES = [
  "tool_missing",
  "lab_worker_unavailable",
  "account_missing",
  "account_not_enabled",
  "identity_unverified",
  "region_not_allowed",
  "capability_missing",
  "quota_insufficient",
  "quota_unverified",
  "execution_role_missing",
  "execution_role_unverified",
  "budget_missing",
  "budget_insufficient",
  "budget_unverified",
  "deadline_too_close",
  "teardown_owner_missing",
  "planning_disabled",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** One missing prerequisite: what it is, what was seen, and exactly what the owner does about it. */
export type Reason = { code: ReasonCode; subject: string; detail: string; remedy: string };

export type ProbeCheck = { id: string; ok: boolean; detail: string };
export type ProbeReport = { checkedAt: string; checks: ProbeCheck[]; reasons: Reason[]; fingerprint: string };

export type AccountFacts = { id: string; accountRef: string; status: string; connectionStatus: string; regions: string[]; scope: string };
type Tri = { ok: true; detail?: string } | { ok: false; detail: string } | { ok: null; detail: string };

/**
 * The read-only views the probes use. Each answers what it saw; `null` means "could not tell", which is a reason too
 * (the owner wires or fixes the reader). There is deliberately no method that creates or changes anything.
 */
export type ProbeDeps = {
  now?: Date;
  /** The Lab worker (linux-lab) as the Lab status reports it. */
  labTarget: () => Promise<{ state: "ready" | "unavailable" | "not_joined" | "unknown"; detail: string }>;
  account: (accountId: string) => Promise<AccountFacts | null>;
  /** A cloud capability the Lab Job needs (egress to the region's endpoints, the credential broker switched on). */
  capability: (id: string, ctx: { account: AccountFacts; region: string }) => Promise<Tri>;
  /** A service quota's current value in the account and region (Service Quotas GetServiceQuota; read only). */
  quota: (q: ExperimentSpec["quotas"][number], ctx: { account: AccountFacts; region: string }) => Promise<{ value: number | null; detail: string }>;
  /** Whether the permissions boundary every experiment role must carry exists (iam:GetPolicy; read only). */
  executionRole: (boundary: string, ctx: { account: AccountFacts }) => Promise<Tri>;
  /** The tenant's budget for this experiment (Phase 31): nothing is reserved here. */
  budget: (tenant: string, capUsd: number) => Promise<{ state: "ok" | "missing" | "insufficient" | "unknown"; remainingUsd?: number; detail: string }>;
  /** The Lab tool catalogue (Phase 21); tests pass their own. */
  catalogue?: { baseCommands: string[]; tools: Record<string, string> };
};

/** The approved Lab tool catalogue, as Phase 21 pins it. */
export const TOOL_CATALOGUE: { baseCommands: string[]; tools: Record<string, string> } = { baseCommands: toolSnapshot.baseCommands, tools: toolSnapshot.tools };

/** A cloud experiment needs at least this long between planning and its deadline (generate, approve, run, tear down). */
export const MIN_HOURS_BEFORE_DEADLINE = 24;

const PLAIN_ROLE_REMEDY = (boundary: string, ref: string) =>
  `In sandbox account ${ref}, create the IAM permissions boundary policy ${boundary} from k8s-deployments' reviewed Lab boundary (Lambda basic execution only), then resume. The Lab never creates or widens IAM itself.`;

export async function probePrerequisites(spec: ExperimentSpec, deps: ProbeDeps): Promise<ProbeReport> {
  const now = deps.now ?? new Date();
  const checks: ProbeCheck[] = [];
  const reasons: Reason[] = [];
  const pass = (id: string, detail: string) => checks.push({ id, ok: true, detail });
  const fail = (id: string, r: Reason) => {
    checks.push({ id, ok: false, detail: r.detail });
    reasons.push(r);
  };
  const region = spec.target.region;

  if (!spec.teardownOwner || spec.teardownOwner.trim().length < 3) {
    fail("teardown-owner", { code: "teardown_owner_missing", subject: "teardown owner", detail: "Nobody is named to own the teardown.", remedy: "Name the person who owns the teardown of this experiment and save it again." });
  } else pass("teardown-owner", `Teardown owner: ${spec.teardownOwner}.`);

  const hoursLeft = (new Date(spec.deadline).getTime() - now.getTime()) / 3_600_000;
  if (hoursLeft < MIN_HOURS_BEFORE_DEADLINE) {
    fail("deadline", { code: "deadline_too_close", subject: "deadline", detail: `The deadline is ${Math.max(0, Math.round(hoursLeft))} hours away; generation, approval, the run and teardown need at least ${MIN_HOURS_BEFORE_DEADLINE}.`, remedy: "Move the deadline at least a day later, or drop the experiment." });
  } else pass("deadline", `Deadline ${spec.deadline}.`);

  const cat = deps.catalogue ?? TOOL_CATALOGUE;
  for (const tool of spec.requiredTools) {
    if (cat.baseCommands.includes(tool)) pass(`tool:${tool}`, `${tool} is in the Lab image's base commands.`);
    else if (cat.tools[tool]) pass(`tool:${tool}`, `${tool} ${cat.tools[tool]} is pinned and approved in the Lab tool catalogue (Phase 21); the Lab image ships it.`);
    else
      fail(`tool:${tool}`, {
        code: "tool_missing",
        subject: `tool ${tool}`,
        detail: `${tool} is neither a base command of the Lab image nor in the approved, pinned Lab tool catalogue.`,
        remedy: `Add [tools.${tool}] to seo-agent/app/data/lab_tools.toml with its version, download URL and both sha256 checksums in a reviewed pull request (Phase 21); once a Lab image with it is released, resume. Nothing else is installed.`,
      });
  }

  const target = await deps.labTarget();
  if (target.state !== "ready") {
    fail("lab-worker", { code: "lab_worker_unavailable", subject: "Lab worker linux-lab", detail: `linux-lab is ${target.state}: ${target.detail}`, remedy: "Lab work runs only on linux-lab and waits for it (LabNodeUnavailable alerts). Bring linux-lab back to Ready, then resume; it never runs elsewhere." });
  } else pass("lab-worker", "linux-lab is Ready.");

  const accountId = spec.target.accountId;
  const account = accountId ? await deps.account(accountId) : null;
  if (!accountId || !account) {
    fail("account", { code: "account_missing", subject: "sandbox account", detail: accountId ? "The chosen sandbox account no longer exists." : "No sandbox account is chosen for this experiment.", remedy: "Register an approved AWS sandbox account in Settings → AI & SEO → Lab → Cloud accounts (Phase 29), choose it for this experiment, then resume." });
  } else {
    if (account.status !== "enabled") {
      fail("account", { code: "account_not_enabled", subject: `account ${account.accountRef}`, detail: `The sandbox account is ${account.status}.`, remedy: `Enable account ${account.accountRef} after it is in the approved sandbox registry (Phase 29), then resume.` });
    } else pass("account", `Account ${account.accountRef} is enabled.`);
    if (account.connectionStatus !== "ok") {
      fail("identity", { code: "identity_unverified", subject: `identity in ${account.accountRef}`, detail: `The last connection test says ${account.connectionStatus}.`, remedy: `Fix the trust policy or the broker's workload identity settings, run the account's connection test until it reads ok, then resume.` });
    } else pass("identity", "The connection test confirmed the sandbox identity.");
    if (!account.regions.includes(region)) {
      fail("region", { code: "region_not_allowed", subject: `region ${region}`, detail: `Account ${account.accountRef} allows ${account.regions.join(", ") || "no region"}.`, remedy: `Choose one of ${account.regions.join(", ") || "the account's regions"} for the experiment, or add ${region} to the account after review, then resume.` });
    } else pass("region", `${region} is allowed for ${account.accountRef}.`);

    for (const cap of spec.cloudCapabilities) {
      const r = await deps.capability(cap.id, { account, region });
      if (r.ok === true) pass(`capability:${cap.id}`, r.detail ?? `${cap.id} is available.`);
      else fail(`capability:${cap.id}`, { code: "capability_missing", subject: `capability ${cap.id}`, detail: r.detail, remedy: capabilityRemedy(cap.id, region) });
    }

    for (const q of spec.quotas) {
      const r = await deps.quota(q, { account, region });
      const id = `quota:${q.service}:${q.name}`;
      if (r.value === null) fail(id, { code: "quota_unverified", subject: `${q.service} quota "${q.name}"`, detail: r.detail, remedy: `Let the broker read Service Quotas (servicequotas:GetServiceQuota, read only) in ${account.accountRef}, or confirm the quota in the console, then resume.` });
      else if (r.value < q.minimum)
        fail(id, { code: "quota_insufficient", subject: `${q.service} quota "${q.name}"`, detail: `${r.value} in ${region}; the experiment needs at least ${q.minimum}.`, remedy: `Request an increase of "${q.name}" to at least ${q.minimum} in ${region} for account ${account.accountRef} in Service Quotas, wait for AWS to grant it, then resume.` });
      else pass(id, `${r.value} ≥ ${q.minimum}.`);
    }

    const role = await deps.executionRole(spec.identity.boundary, { account });
    if (role.ok === true) pass("execution-role", role.detail ?? `Permissions boundary ${spec.identity.boundary} exists.`);
    else if (role.ok === false) fail("execution-role", { code: "execution_role_missing", subject: `execution role boundary ${spec.identity.boundary}`, detail: role.detail, remedy: PLAIN_ROLE_REMEDY(spec.identity.boundary, account.accountRef) });
    else fail("execution-role", { code: "execution_role_unverified", subject: `execution role boundary ${spec.identity.boundary}`, detail: role.detail, remedy: `Let the broker read IAM policies (iam:GetPolicy on ${spec.identity.boundary}, read only), or confirm the boundary exists, then resume.` });

    const b = await deps.budget(account.scope, spec.budget.capUsd);
    if (b.state === "ok") pass("budget", b.detail);
    else if (b.state === "missing") fail("budget", { code: "budget_missing", subject: `budget for ${account.scope}`, detail: b.detail, remedy: `Set a Lab cloud budget for tenant ${account.scope} of at least $${spec.budget.capUsd} (Phase 31), then resume.` });
    else if (b.state === "insufficient")
      fail("budget", { code: "budget_insufficient", subject: `budget for ${account.scope}`, detail: b.detail, remedy: `Raise tenant ${account.scope}'s remaining budget to at least $${spec.budget.capUsd}${b.remainingUsd !== undefined ? ` (now $${b.remainingUsd.toFixed(2)} left)` : ""}, or lower this experiment's cap, then resume.` });
    else fail("budget", { code: "budget_unverified", subject: `budget for ${account.scope}`, detail: b.detail, remedy: "Turn on Lab cloud spend tracking (Phase 31) so the budget can be read, then resume." });
  }

  return { checkedAt: now.toISOString(), checks, reasons, fingerprint: reasonFingerprint(reasons) };
}

function capabilityRemedy(id: string, region: string): string {
  if (id === "credentials.broker") return "Switch the Lab credential broker on (LAB_CLOUD_CREDENTIALS=on, with its workload identity settings) after the account is approved, then resume.";
  if (id === "egress.aws") return `Allow the Lab Job's egress to ${region}'s Lambda, CloudWatch Logs and STS endpoints only, in a reviewed change to the Lab network policy in jithendar.com, then resume.`;
  return `Give the sandbox session the read or invoke permission ${id} needs for the experiment's own resources only, in a reviewed change to the broker's session policy, then resume.`;
}

/** Same reasons, same fingerprint: the owner is told once per new set of reasons, not on every probe. */
export const reasonFingerprint = (reasons: Reason[]) => digestOf(reasons.map((r) => `${r.code}|${r.subject}`).sort());

/** The owner's notice: one line per reason with its remedy, no account secret or credential. */
export function waitingNotice(spec: ExperimentSpec, reasons: Reason[]): { subject: string; text: string } {
  return {
    subject: `Lab experiment ${spec.experimentId} is waiting for ${reasons.length} prerequisite${reasons.length === 1 ? "" : "s"}`,
    text: [
      `The cloud experiment "${spec.title}" (${spec.experimentId}) cannot start until these are fixed. Nothing was created in any account.`,
      "",
      ...reasons.map((r, i) => `${i + 1}. ${r.subject}: ${r.detail}\n   What to do: ${r.remedy}`),
      "",
      "After fixing them, resume the experiment: every prerequisite is checked again first.",
    ].join("\n"),
  };
}
