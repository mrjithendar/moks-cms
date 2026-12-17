import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { PRODUCTION, REGISTRY, SANDBOX } from "./lab-cloud-helpers";

/**
 * KAN-209 (D-414, migration 0125): infrastructure policy, plan approvals and the apply gate. Terraform plan JSON
 * fixtures (tests/fixtures/lab-infra) are evaluated against the policy bundle in Git; approvals bind digests, target,
 * policy version and limits; the gate re-checks immediately before apply and fails closed; cleanup stays available.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { evaluatePlan, planDigest, sourceDigest, limitsSchema, ACTIVE_POLICY, sanitisedDiff } = await import("@/lib/lab-cloud/infra-policy");
const { submitPlan, approvePlan, invalidateStaleApprovals, listApprovals } = await import("@/lib/lab-cloud/approvals");
const { checkBeforeApply, markApplied, provisioningState } = await import("@/lib/lab-cloud/apply-gate");
const { labOwnership, cleanupDue, OWNER_TAG, EXPERIMENT_TAG, EXPIRES_TAG } = await import("@/lib/lab-cloud/ownership");
const { createAccount, updateAccount } = await import("@/lib/lab-cloud/accounts");
const { setBudget, reserve } = await import("@/lib/lab-cloud/spend");
const approvalsRoute = await import("@/app/api/admin/lab/cloud/approvals/route");
const oneRoute = await import("@/app/api/admin/lab/cloud/approvals/[id]/route");
const { LabCloudApprovals } = await import("@/app/admin/settings/sections/lab-cloud");
const { renderToStaticMarkup } = await import("react-dom/server");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const OWNER = { id: "owner", label: "owner@example.com" };
const LAB = { id: null, label: "lab:exp-lambda-1" };
const NOW = new Date("2026-12-17T08:00:00Z");
const EXP = "exp-lambda-1";
const SRC = sourceDigest([{ path: "main.tf", content: 'resource "aws_lambda_function" "hello" {}' }]);
const fixture = (name: string) => JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra", `${name}.json`), "utf8")) as Record<string, unknown>;
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const on = { provisioning: async () => ({ enabled: true, reason: "on" }) };

let db: Db;
let accountId: string;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  currentUser = ADMIN;
  const a = await createAccount(OWNER, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${SANDBOX}:role/moks-lab-broker` });
  accountId = (await updateAccount(OWNER, a.id, { action: "enable" }, REGISTRY)).id;
  // The apply gate also needs the experiment's spend reserved within its tenant's budget (D-415).
  await setBudget(OWNER, { tenant: "team-a", experimentUsd: 5, dailyUsd: 10, monthlyUsd: 50 });
  expect(await reserve(LAB, { experimentId: EXP, accountId, estimateUsd: 1 }, { now: NOW })).toMatchObject({ status: "reserved" });
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
});

const ctx = (over: Record<string, unknown> = {}) => ({ accountRef: SANDBOX, region: "eu-central-1", experimentId: EXP, accountRegions: ["eu-central-1"], limits: limitsSchema.parse({}), publicRoutes: [] as string[], now: NOW, productionAccounts: [PRODUCTION], ...over });
const codes = (name: string, over: Record<string, unknown> = {}) => [...new Set(evaluatePlan(fixture(name), ctx(over)).reasons.map((r) => r.code))].sort();

/** Submit as the Lab, approve as the owner, both at NOW. */
async function approved(plan = fixture("minimal-lambda")) {
  const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: SRC, plan }, { registry: REGISTRY, now: NOW });
  return approvePlan(OWNER, approval.id, 60, { now: NOW, registry: REGISTRY });
}
const apply = (approvalId: string, over: Partial<{ plan: unknown; sourceDigest: string; region: string; now: Date }> = {}) =>
  checkBeforeApply(OWNER, { approvalId, accountId, region: over.region ?? "eu-central-1", experimentId: EXP, plan: over.plan ?? fixture("minimal-lambda"), sourceDigest: over.sourceDigest ?? SRC }, { ...on, registry: REGISTRY, now: over.now ?? new Date(NOW.getTime() + 5 * 60_000) });

describe("infrastructure policy (KAN-209)", () => {
  it("allows the minimal Lambda fixture", () => {
    const e = evaluatePlan(fixture("minimal-lambda"), ctx());
    expect(e.reasons).toEqual([]);
    expect(e).toMatchObject({ decision: "allow", policyVersion: "lab-infra/v1", counts: { aws_lambda_function: 1, aws_iam_role: 1, aws_cloudwatch_log_group: 1, aws_iam_role_policy_attachment: 1 } });
  });

  it("rejects a production target, a forbidden region, excess capacity and an unapproved public route", () => {
    expect(codes("production-target")).toContain("production_target");
    expect(codes("minimal-lambda", { accountRef: PRODUCTION })).toContain("production_target");
    expect(codes("forbidden-region")).toEqual(["region_forbidden"]);
    expect(codes("minimal-lambda", { region: "us-west-2", accountRegions: ["us-west-2"] })).toEqual(["region_forbidden"]);
    expect(codes("excessive-capacity")).toEqual(["capacity_exceeded"]);
    const cap = evaluatePlan(fixture("excessive-capacity"), ctx()).reasons.map((r) => r.message).join(" ");
    expect(cap).toMatch(/memory_size = 3008/);
    expect(cap).toMatch(/reserved_concurrent_executions = 50/);
    expect(cap).toMatch(/3 × aws_lambda_function: at most 2/);
    expect(codes("public-url")).toEqual(["public_endpoint"]);
    expect(codes("public-url", { publicRoutes: ["aws_lambda_function_url.hello"] })).toEqual([]); // approved explicitly
  });

  it("rejects provisioners, unknown providers and resources, IAM privilege changes and missing ownership tags", () => {
    expect(codes("provisioner")).toEqual(["provisioner_forbidden"]);
    expect(codes("unknown-provider")).toEqual(["provider_unsupported", "resource_unknown"]);
    expect(codes("iam-wildcard")).toEqual(["privilege_escalation"]);
    expect(evaluatePlan(fixture("iam-wildcard"), ctx()).reasons.map((r) => r.message).join(" ")).toMatch(/AdministratorAccess/);
    expect(codes("missing-tags")).toEqual(["expiry_missing", "ownership_missing"]);
    expect(codes("minimal-lambda", { now: new Date("2026-12-16T08:00:00Z") })).toEqual(["expiry_invalid"]); // more than 24 h away
    expect(codes("minimal-lambda", { experimentId: "exp-other-1" })).toEqual(["name_outside_experiment", "ownership_missing"]);
    expect(evaluatePlan({ hello: "world" }, ctx())).toMatchObject({ decision: "deny", reasons: [{ code: "malformed_plan" }] });
  });

  it("shows a sanitised diff: sensitive values masked, unknown values marked, credentials redacted", () => {
    const diff = sanitisedDiff(fixture("minimal-lambda"));
    const fn = diff.find((d) => d.address === "aws_lambda_function.hello")!;
    expect(fn.actions).toEqual(["create"]);
    expect(fn.changes.find((c) => c.path === "environment")!.after).toBe("(sensitive)");
    expect(fn.changes.find((c) => c.path === "role")!.after).toBe("(known after apply)");
    expect(JSON.stringify(diff)).not.toContain("do-not-show-this-value");
    const leaky = fixture("minimal-lambda");
    (leaky.resource_changes as { change: { after: Record<string, unknown> } }[])[3]!.change.after.description = "key ASIAFAKEFAKEFAKEFAKE";
    expect(JSON.stringify(sanitisedDiff(leaky))).not.toContain("ASIAFAKEFAKEFAKEFAKE");
  });

  it("hashes plans canonically and ignores the plan's timestamp", () => {
    const p = fixture("minimal-lambda");
    expect(planDigest({ ...p, timestamp: "2027-01-01T00:00:00Z" })).toBe(planDigest(p));
    expect(planDigest(fixture("public-url"))).not.toBe(planDigest(p));
    expect(OWNER_TAG).toEqual(ACTIVE_POLICY.ownerTag);
    expect([EXPERIMENT_TAG, EXPIRES_TAG]).toEqual([ACTIVE_POLICY.experimentTag, ACTIVE_POLICY.expiresTag]);
  });
});

describe("plan approvals and the apply gate (KAN-209)", () => {
  it("records a denied plan with its reasons and refuses to approve it", async () => {
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: SRC, plan: fixture("public-url") }, { registry: REGISTRY, now: NOW });
    expect(approval.status).toBe("denied");
    expect((approval.decision.reasons as { code: string }[]).map((r) => r.code)).toEqual(["public_endpoint"]);
    await expect(approvePlan(OWNER, approval.id, 60, { now: NOW, registry: REGISTRY })).rejects.toThrow(/only a pending plan/);
  });

  it("separates authoring from approval", async () => {
    const res = await approvalsRoute.POST(req("/api/admin/lab/cloud/approvals", "POST", { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: SRC, plan: fixture("minimal-lambda") }));
    expect(res.status).toBe(201);
    const { approval } = (await res.json()) as { approval: { id: string; status: string; authoredBy: string } };
    expect(approval).toMatchObject({ authoredBy: "admin@example.com" });
    // The API approves under the registry in Git, which is empty: refused for the registry and, above all, the author.
    const own = await oneRoute.PATCH(req(`/api/admin/lab/cloud/approvals/${approval.id}`, "PATCH", { action: "approve" }), { params: Promise.resolve({ id: approval.id }) });
    expect(own.status).toBe(422);
    expect(((await own.json()) as { issues: string[] }).issues).toContain("The plan's author cannot approve it: another person approves.");
    await expect(db.execute(sql`update lab_infra_approval set approved_by = authored_by where id = ${approval.id}`)).rejects.toThrow(); // the database agrees
  });

  it("lets an approved, unchanged plan through immediately before apply, once", async () => {
    const a = await approved();
    expect(a).toMatchObject({ status: "approved", approvedBy: OWNER.label, authoredBy: LAB.label, policyVersion: "lab-infra/v1" });
    expect(await apply(a.id)).toEqual({ ok: true, approvalId: a.id });
    await markApplied(OWNER, a.id);
    expect(await apply(a.id)).toMatchObject({ ok: false, reasons: [{ code: "not_approved" }] });
    await expect(markApplied(OWNER, a.id)).rejects.toMatchObject({ status: 409 });
  });

  it("blocks a plan changed after approval, another source, another target, and an expired approval", async () => {
    const a = await approved();
    const changed = fixture("minimal-lambda");
    (changed.resource_changes as { change: { after: Record<string, unknown> } }[])[3]!.change.after.memory_size = 256;
    expect(evaluatePlan(changed, ctx()).decision).toBe("allow"); // still within policy, but not what was approved
    const blocked = (r: Awaited<ReturnType<typeof apply>>) => (r.ok ? [] : r.reasons.map((x) => x.code));
    expect(blocked(await apply(a.id, { plan: changed }))).toEqual(["plan_changed"]);
    expect(blocked(await apply(a.id, { sourceDigest: "f".repeat(64) }))).toEqual(["source_changed"]);
    expect(blocked(await apply(a.id, { region: "eu-west-1" }))).toContain("target_changed");
    expect(blocked(await apply(a.id, { now: new Date(NOW.getTime() + 61 * 60_000) }))).toEqual(["approval_expired"]);
    const audit = (await db.select().from(schema.auditLog)).filter((x) => x.action === "lab.cloud.apply.blocked");
    expect(audit).toHaveLength(4);
  });

  it("blocks while provisioning is off (the default), when the account is disabled, and under another policy version", async () => {
    const a = await approved();
    expect(await provisioningState({})).toMatchObject({ enabled: false });
    const off = await checkBeforeApply(OWNER, { approvalId: a.id, accountId, region: "eu-central-1", experimentId: EXP, plan: fixture("minimal-lambda"), sourceDigest: SRC }, { registry: REGISTRY, now: NOW });
    expect(off).toMatchObject({ ok: false, reasons: [{ code: "provisioning_off" }] });
    const v2 = { ...ACTIVE_POLICY, version: "lab-infra/v2" };
    const r = await checkBeforeApply(OWNER, { approvalId: a.id, accountId, region: "eu-central-1", experimentId: EXP, plan: fixture("minimal-lambda"), sourceDigest: SRC }, { ...on, policy: v2, registry: REGISTRY, now: NOW });
    expect(r.ok ? [] : r.reasons.map((x) => x.code)).toEqual(["policy_changed", "policy_changed"]);
    await updateAccount(OWNER, accountId, { action: "disable" }, REGISTRY);
    expect(await apply(a.id)).toMatchObject({ ok: false, reasons: [{ code: "account_not_enabled" }] });
    expect(await invalidateStaleApprovals(OWNER, "account disabled")).toBe(1);
    expect((await listApprovals())[0]).toMatchObject({ status: "invalidated", invalidatedReason: "account disabled" });
  });

  it("fails closed when the policy engine is down, while cleanup by ownership stays available", async () => {
    const a = await approved();
    const down = await checkBeforeApply(OWNER, { approvalId: a.id, accountId, region: "eu-central-1", experimentId: EXP, plan: fixture("minimal-lambda"), sourceDigest: SRC }, {
      ...on,
      registry: REGISTRY,
      now: NOW,
      evaluate: () => {
        throw new Error("policy engine unavailable");
      },
    });
    expect(down).toMatchObject({ ok: false, reasons: [{ code: "gate_error" }] });
    // Cleanup reads tags only: no policy, approval or switch.
    const own = labOwnership({ "moks:owner": "moks-lab", "moks:experiment": EXP, "moks:expires-at": "2026-12-17T07:00:00Z" });
    expect(own).toMatchObject({ verdict: "verified", experimentId: EXP });
    expect(cleanupDue(own, NOW)).toBe(true);
    expect(labOwnership({ "moks:owner": "moks-lab" }).verdict).toBe("partial");
    expect(labOwnership({ Name: "someone else's" }).verdict).toBe("foreign");
  });

  it("draws approvals on the Lab page with reasons and the sanitised diff, without sensitive values", async () => {
    await approved();
    await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: SRC, plan: fixture("public-url") }, { registry: REGISTRY, now: NOW });
    const waiting = fixture("minimal-lambda");
    (waiting.resource_changes as { change: { after: Record<string, unknown> } }[])[3]!.change.after.memory_size = 256;
    await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: SRC, plan: waiting }, { registry: REGISTRY, now: NOW });
    const html = renderToStaticMarkup(LabCloudApprovals({ data: { accounts: [], broker: { enabled: false, missing: [], audience: "sts.amazonaws.com", sessionSeconds: 900 }, registry: { version: 1, sandbox: 0, production: 0 }, error: null, approvals: await listApprovals(), policyVersion: "lab-infra/v1", approvalsError: null } }));
    expect(html).toContain("Infrastructure plan approvals (3)");
    expect(html).toContain("not approved");
    expect(html).toContain("was not approved");
    expect(html).toContain("Sanitised diff");
    expect(html).toContain("(sensitive)");
    expect(html).not.toContain("do-not-show-this-value");
    expect(html).toContain("Approve for 1 hour");
  });
});

describe("migration 0125 (KAN-209)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0125_lab_infra_approval.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0125_lab_infra_approval.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("refuses an approval longer than a day or without an approver, applies twice and rolls back", async () => {
    const a = await approved();
    await expect(db.execute(sql`update lab_infra_approval set expires_at = approved_at + interval '25 hours' where id = ${a.id}`)).rejects.toThrow();
    await expect(db.execute(sql`update lab_infra_approval set approved_by = null where id = ${a.id}`)).rejects.toThrow();
    await expect(db.execute(sql`update lab_infra_approval set plan_digest = 'abc' where id = ${a.id}`)).rejects.toThrow();
    await run(UP);
    expect((await db.select().from(schema.labInfraApproval).where(eq(schema.labInfraApproval.id, a.id)))).toHaveLength(1);
    // Later migrations that depend on this table are rolled back first, newest first (0126, D-415).
    for (const f of ["0139_lab_brand.down.sql", "0131_lab_publication.down.sql", "0130_lab_media.down.sql", "0129_lab_benchmark.down.sql", "0128_lab_experiment_run.down.sql", "0126_lab_cloud_spend.down.sql"]) {
      const later = path.resolve(migrationsDir(), "..", "rollback", f);
      if (existsSync(later)) await run(later);
    }
    await run(DOWN);
    expect(await hasTable("lab_infra_approval")).toBe(false);
    expect(await hasTable("lab_cloud_account")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0125_lab_infra_approval.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("lab_infra_approval")).toBe(true);
  });
});
