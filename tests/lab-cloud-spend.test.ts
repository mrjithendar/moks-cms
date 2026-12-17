import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { REGISTRY, SANDBOX, brokerOn, fakeSts, issuer } from "./lab-cloud-helpers";

/**
 * KAN-210 (D-415, migration 0126): cloud spend control (atomic reservations, unknown estimates, hard limits, delayed
 * charges), the provisioning kill switch, the append-only Lab cloud audit and the recovery of abandoned resources
 * (reconciler with a fake cloud, lost CMS state, incomplete tags, refused cleanup, the cloud-side sweep).
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const { createAccount, updateAccount, listAccounts } = await import("@/lib/lab-cloud/accounts");
const { setBudget, reserve, reviewReservation, recordUsage, recordCharges, releaseReservation, tenantUsage, spendView } = await import("@/lib/lab-cloud/spend");
const { killSwitchState, setKillSwitch } = await import("@/lib/lab-cloud/control");
const { provisioningState, checkBeforeApply, markApplied } = await import("@/lib/lab-cloud/apply-gate");
const { reconcile, recordApplied, cloudSideSweep, liftQuarantine, CloudPermissionError } = await import("@/lib/lab-cloud/reconciler");
const { submitPlan, approvePlan } = await import("@/lib/lab-cloud/approvals");
const { sourceDigest } = await import("@/lib/lab-cloud/infra-policy");
const { issueCredentials } = await import("@/lib/lab-cloud/broker");
const controlRoute = await import("@/app/api/admin/lab/cloud/control/route");
const { LabCloudSpend } = await import("@/app/admin/settings/sections/lab-cloud");
const { renderToStaticMarkup } = await import("react-dom/server");
type CloudResource = import("@/lib/lab-cloud/reconciler").CloudResource;

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const OWNER = { id: "owner", label: "owner@example.com" };
const LAB = { id: null, label: "lab:system" };
const NOW = new Date("2026-12-17T08:00:00Z");
const PAST = "2026-12-17T07:00:00Z";
const FUTURE = "2026-12-17T20:00:00Z";
const EXP = "exp-lambda-1";

let db: Db;
let accountId: string;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  currentUser = ADMIN;
  const a = await createAccount(OWNER, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${SANDBOX}:role/moks-lab-broker` });
  accountId = (await updateAccount(OWNER, a.id, { action: "enable" }, REGISTRY)).id;
  await setBudget(OWNER, { tenant: "team-a", experimentUsd: 2, dailyUsd: 3, monthlyUsd: 10 });
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
});

const labTags = (exp: string, expires: string) => ({ "moks:owner": "moks-lab", "moks:experiment": exp, "moks:expires-at": expires });
const fn = (id: string, tags: Record<string, string>): CloudResource => ({ id: `arn:aws:lambda:eu-central-1:${SANDBOX}:function:${id}`, type: "aws_lambda_function", region: "eu-central-1", tags });
/** A fake sandbox account: lists what it holds, deletes on request, or refuses (permission denied). */
function fakeCloud(resources: CloudResource[], opts: { denyDelete?: boolean; denyList?: boolean } = {}) {
  const store = new Map(resources.map((r) => [r.id, r]));
  const removed: string[] = [];
  return {
    removed,
    held: () => [...store.keys()],
    adapter: {
      async list() {
        if (opts.denyList) throw new CloudPermissionError("AccessDenied: tag:GetResources");
        return [...store.values()];
      },
      async remove(_a: unknown, r: CloudResource) {
        if (opts.denyDelete) throw new CloudPermissionError("AccessDenied: lambda:DeleteFunction");
        store.delete(r.id);
        removed.push(r.id);
      },
    },
  };
}
const cloudAudits = async () => rowsOf<{ action: string; target: string | null }>(await db.execute(sql`select action, target from lab_cloud_audit order by id`));
const resourceState = async (providerId: string) => (await db.select().from(schema.labCloudResource).where(eq(schema.labCloudResource.providerId, providerId)))[0]?.state;

describe("spend reservations (KAN-210)", () => {
  it("reserves atomically: of two experiments racing for one budget, exactly one gets it", async () => {
    const results = await Promise.all(["exp-race-a", "exp-race-b"].map((e) => reserve(LAB, { experimentId: e, accountId, estimateUsd: 2 }, { now: NOW })));
    expect(results.map((r) => r.status).sort()).toEqual(["refused", "reserved"]);
    expect(results.find((r) => r.status === "refused")!.reason).toMatch(/daily budget/);
    expect(await tenantUsage(db, "team-a", NOW)).toEqual({ day: 2, month: 2 });
    // One reservation per experiment, idempotent.
    const winner = results[0]!.status === "reserved" ? "exp-race-a" : "exp-race-b";
    const again = await reserve(LAB, { experimentId: winner, accountId, estimateUsd: 0.5 }, { now: NOW });
    expect(again).toMatchObject({ status: "reserved", created: false });
    await expect(db.execute(sql`insert into lab_cloud_reservation (experiment_id, tenant, account_id, estimate_usd, status, max_resources, max_invocations, max_runtime_seconds) values ('exp-race-a', 'team-a', ${accountId}, 1, 'reserved', 1, 1, 1)`)).rejects.toThrow();
  });

  it("refuses beyond the per-experiment and monthly limits, without a budget and above the hard limits", async () => {
    expect(await reserve(LAB, { experimentId: "exp-big-1", accountId, estimateUsd: 2.5 }, { now: NOW })).toMatchObject({ status: "refused", reason: expect.stringMatching(/per-experiment/) });
    await setBudget(OWNER, { tenant: "team-a", experimentUsd: 2, dailyUsd: 10, monthlyUsd: 10 });
    for (const [i, day] of ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].entries()) {
      expect(await reserve(LAB, { experimentId: `exp-month-${i}`, accountId, estimateUsd: 2 }, { now: new Date(`${day}T08:00:00Z`) })).toMatchObject({ status: "reserved" });
    }
    expect(await reserve(LAB, { experimentId: "exp-month-x", accountId, estimateUsd: 2 }, { now: NOW })).toMatchObject({ status: "reserved" });
    expect(await reserve(LAB, { experimentId: "exp-month-y", accountId, estimateUsd: 0.5 }, { now: NOW })).toMatchObject({ status: "refused", reason: expect.stringMatching(/monthly budget/) });
    expect(await reserve(LAB, { experimentId: "exp-hard-1", accountId, estimateUsd: 0, limits: { maxInvocations: 50_000 } }, { now: NOW })).toMatchObject({ status: "refused", reason: expect.stringMatching(/hard limits/) });
    await db.execute(sql`delete from lab_cloud_budget`);
    expect(await reserve(LAB, { experimentId: "exp-none-1", accountId, estimateUsd: 0.1 }, { now: NOW })).toMatchObject({ status: "refused", reason: expect.stringMatching(/No budget/) });
  });

  it("sends an unknown estimate to review; the review reserves or refuses it against the budget", async () => {
    const r = await reserve(LAB, { experimentId: "exp-unknown-1", accountId }, { now: NOW });
    expect(r).toMatchObject({ status: "needs_review", created: true });
    expect(await reviewReservation(OWNER, r.reservationId!, 9, { now: NOW })).toMatchObject({ status: "refused" });
    const r2 = await reserve(LAB, { experimentId: "exp-unknown-2", accountId, estimateUsd: null }, { now: NOW });
    expect(await reviewReservation(OWNER, r2.reservationId!, 1, { now: NOW })).toMatchObject({ status: "reserved" });
    await expect(reviewReservation(OWNER, r2.reservationId!, 1, { now: NOW })).rejects.toThrow(/waiting for review/);
    await expect(db.execute(sql`update lab_cloud_reservation set status = 'reserved', estimate_usd = null where id = ${r.reservationId}`)).rejects.toThrow(); // the database agrees
  });

  it("counts delayed billing lines once, by billing line id, and the larger of estimate and charges", async () => {
    await reserve(LAB, { experimentId: EXP, accountId, estimateUsd: 1 }, { now: NOW });
    expect(await recordCharges(LAB, [{ billingLineId: "line-1", accountId, experimentId: EXP, amountUsd: 0.4, usageDate: "2026-12-17" }])).toEqual({ recorded: 1, duplicates: 0 });
    expect((await tenantUsage(db, "team-a", NOW)).day).toBe(1); // the estimate still holds the place
    await releaseReservation(LAB, EXP, NOW);
    // The same line again (a replayed export) and a late line days after the experiment ended.
    expect(await recordCharges(LAB, [{ billingLineId: "line-1", accountId, experimentId: EXP, amountUsd: 0.4, usageDate: "2026-12-17" }, { billingLineId: "line-2", accountId, experimentId: EXP, amountUsd: 1.1, usageDate: "2026-12-17" }])).toEqual({ recorded: 1, duplicates: 1 });
    expect(await recordCharges(LAB, [{ billingLineId: "line-2", accountId, experimentId: EXP, amountUsd: 1.1, usageDate: "2026-12-17" }])).toEqual({ recorded: 0, duplicates: 1 });
    const [res] = await db.select().from(schema.labCloudReservation).where(eq(schema.labCloudReservation.experimentId, EXP));
    expect(Number(res!.chargedUsd)).toBeCloseTo(1.5);
    expect((await tenantUsage(db, "team-a", NOW)).day).toBeCloseTo(1.5);
    // A line no reservation claims still counts toward the tenant's month.
    await recordCharges(LAB, [{ billingLineId: "line-3", accountId, experimentId: null, amountUsd: 0.25, usageDate: "2026-12-17" }]);
    expect((await tenantUsage(db, "team-a", NOW)).month).toBeCloseTo(1.75);
  });

  it("stops an experiment at a hard limit whatever billing says: credentials revoked, resources due", async () => {
    await reserve(LAB, { experimentId: EXP, accountId, estimateUsd: 0, limits: { maxInvocations: 100 } }, { now: NOW });
    expect(await recordUsage(LAB, EXP, { invocations: 50 })).toEqual({ stopped: false, breaches: [] });
    expect(await recordUsage(LAB, EXP, { invocations: 101 })).toMatchObject({ stopped: true, breaches: ["invocations 101 > 100"] });
    expect(await db.select().from(schema.labCloudRevocation)).toHaveLength(1);
    const oidc = issuer();
    const out = await issueCredentials(LAB, { accountId, experimentId: EXP, tenant: "team-a", region: "eu-central-1" }, { config: brokerOn, registry: REGISTRY, adapter: () => fakeSts().adapter, token: async () => oidc.token(), jwks: async () => oidc.jwks });
    expect(out).toMatchObject({ ok: false, reason: "experiment_revoked" });
    const r = fn("moks-lab-exp-lambda-1-hello", labTags(EXP, FUTURE));
    await recordApplied(LAB, accountId, EXP, [r]);
    const cloud = fakeCloud([r]);
    expect((await reconcile(LAB, accountId, cloud.adapter, { now: NOW })).deleted).toEqual([r.id]); // not expired, but stopped
  });
});

describe("kill switch (KAN-210)", () => {
  it("is off by default and when unreadable; provisioning needs both the switch and the flag", async () => {
    expect(await killSwitchState()).toMatchObject({ enabled: false, readable: true });
    expect(await provisioningState({ LAB_CLOUD_PROVISIONING: "on" })).toMatchObject({ enabled: false, reason: expect.stringMatching(/kill switch is off/) });
    await setKillSwitch(OWNER, true, "owner approved the sandbox trial");
    expect(await provisioningState({ LAB_CLOUD_PROVISIONING: "on" })).toEqual({ enabled: true, reason: "on" });
    expect(await provisioningState({})).toMatchObject({ enabled: false });
    expect(await provisioningState({ LAB_CLOUD_PROVISIONING: "on" }, async () => ({ enabled: true, readable: false }))).toMatchObject({ enabled: false });
    expect(await provisioningState({ LAB_CLOUD_PROVISIONING: "on" }, async () => Promise.reject(new Error("db down")))).toMatchObject({ enabled: false });
    expect((await cloudAudits()).map((a) => a.action)).toContain("provisioning.on");
  });

  it("blocks apply while off, but cleanup still deletes expired Lab resources", async () => {
    vi.stubEnv("LAB_CLOUD_PROVISIONING", "on");
    await setKillSwitch(OWNER, false, "incident");
    const fixture = JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8")) as Record<string, unknown>;
    const src = sourceDigest([{ path: "main.tf", content: "x" }]);
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: src, plan: fixture }, { registry: REGISTRY, now: NOW });
    await approvePlan(OWNER, approval.id, 60, { now: NOW, registry: REGISTRY });
    await reserve(LAB, { experimentId: EXP, accountId, approvalId: approval.id, estimateUsd: 1 }, { now: NOW });
    const req = { approvalId: approval.id, accountId, region: "eu-central-1", experimentId: EXP, plan: fixture, sourceDigest: src };
    expect(await checkBeforeApply(OWNER, req, { registry: REGISTRY, now: NOW })).toMatchObject({ ok: false, reasons: [{ code: "provisioning_off" }] });
    await setKillSwitch(OWNER, true, "incident over");
    expect(await checkBeforeApply(OWNER, req, { registry: REGISTRY, now: NOW })).toEqual({ ok: true, approvalId: approval.id });
    await markApplied(OWNER, approval.id);
    await setKillSwitch(OWNER, false, "freeze again");
    const r = fn("moks-lab-exp-lambda-1-hello", labTags(EXP, PAST));
    await recordApplied(LAB, accountId, EXP, [r]);
    const cloud = fakeCloud([r]);
    expect((await reconcile(LAB, accountId, cloud.adapter, { now: NOW })).deleted).toEqual([r.id]);
    expect(cloud.removed).toEqual([r.id]);
    expect((await cloudAudits()).map((a) => a.action)).toEqual(expect.arrayContaining(["apply.blocked", "apply.allowed", "resource.deleted"]));
  });

  it("blocks apply without a reservation or with one waiting for review", async () => {
    vi.stubEnv("LAB_CLOUD_PROVISIONING", "on");
    await setKillSwitch(OWNER, true, "on");
    const fixture = JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8")) as Record<string, unknown>;
    const src = sourceDigest([{ path: "main.tf", content: "x" }]);
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: src, plan: fixture }, { registry: REGISTRY, now: NOW });
    await approvePlan(OWNER, approval.id, 60, { now: NOW, registry: REGISTRY });
    const req = { approvalId: approval.id, accountId, region: "eu-central-1", experimentId: EXP, plan: fixture, sourceDigest: src };
    expect(await checkBeforeApply(OWNER, req, { registry: REGISTRY, now: NOW })).toMatchObject({ ok: false, reasons: [{ code: "no_reservation" }] });
    await reserve(LAB, { experimentId: EXP, accountId, approvalId: approval.id }, { now: NOW }); // the approval's limits carry no estimate
    expect(await checkBeforeApply(OWNER, req, { registry: REGISTRY, now: NOW })).toMatchObject({ ok: false, reasons: [{ code: "no_reservation", message: expect.stringMatching(/needs_review/) }] });
  });
});

describe("reconciler (KAN-210)", () => {
  it("deletes only verified, expired resources in the inventory; quarantines incomplete tags; never touches others", async () => {
    const expired = fn("moks-lab-exp-lambda-1-old", labTags(EXP, PAST));
    const live = fn("moks-lab-exp-lambda-1-new", labTags(EXP, FUTURE));
    const partial = fn("moks-lab-exp-lambda-1-half", { "moks:owner": "moks-lab", "moks:experiment": EXP });
    const foreign = fn("billing-exporter", { team: "finance" });
    const stranger = fn("moks-lab-exp-stranger-1-x", labTags("exp-stranger-1", PAST));
    await recordApplied(LAB, accountId, EXP, [expired, live]);
    const cloud = fakeCloud([expired, live, partial, foreign, stranger]);
    const report = await reconcile(LAB, accountId, cloud.adapter, { now: NOW });
    expect(report).toMatchObject({ deleted: [expired.id], kept: [live.id], quarantined: [partial.id], unknown: [stranger.id], untouched: 1, accountQuarantined: false, rebuilt: false });
    expect(cloud.held().sort()).toEqual([live.id, partial.id, foreign.id, stranger.id].sort());
    expect(await resourceState(expired.id)).toBe("deleted");
    expect(await resourceState(partial.id)).toBe("quarantined");
    expect(await resourceState(stranger.id)).toBe("unknown");
    expect(await resourceState(foreign.id)).toBeUndefined(); // not even recorded
    const { renderMetrics } = await import("@/lib/metrics");
    const text = await renderMetrics();
    expect(text).toMatch(/moks_lab_cloud_cleanup_total\{outcome="quarantined"\} [1-9]/);
    expect(text).toMatch(/moks_lab_cloud_resources\{state="quarantined"\} 1/);
    // A resource deleted elsewhere (the cloud-side sweep) is marked gone on the next run.
    await cloudSideSweep(cloud.adapter, { accountRef: SANDBOX, regions: ["eu-central-1"] }, new Date("2026-12-17T21:00:00Z"));
    expect((await reconcile(LAB, accountId, cloud.adapter, { now: new Date("2026-12-17T21:00:00Z") })).gone.sort()).toEqual([live.id, stranger.id].sort());
  });

  it("quarantines the account when cleanup is refused, which blocks new sessions and reservations until lifted", async () => {
    const expired = fn("moks-lab-exp-lambda-1-old", labTags(EXP, PAST));
    await recordApplied(LAB, accountId, EXP, [expired]);
    const report = await reconcile(LAB, accountId, fakeCloud([expired], { denyDelete: true }).adapter, { now: NOW });
    expect(report).toMatchObject({ failed: [expired.id], accountQuarantined: true });
    expect(await resourceState(expired.id)).toBe("delete_failed");
    expect((await listAccounts())[0]).toMatchObject({ quarantineReason: expect.stringMatching(/permission denied/) });
    expect(await reserve(LAB, { experimentId: "exp-next-1", accountId, estimateUsd: 0.1 }, { now: NOW })).toMatchObject({ status: "refused", reason: expect.stringMatching(/quarantined/) });
    const oidc = issuer();
    const out = await issueCredentials(LAB, { accountId, experimentId: "exp-next-1", tenant: "team-a", region: "eu-central-1" }, { config: brokerOn, registry: REGISTRY, adapter: () => fakeSts().adapter, token: async () => oidc.token(), jwks: async () => oidc.jwks });
    expect(out).toMatchObject({ ok: false, reason: "account_quarantined" });
    const critical = (await db.select().from(schema.auditLog)).filter((a) => a.action === "lab.cloud.account.quarantine");
    expect(critical).toHaveLength(1);
    // A listing refused for permissions quarantines too, and deletes nothing.
    await liftQuarantine(OWNER, accountId, "cleanup role fixed");
    expect(await reserve(LAB, { experimentId: "exp-next-1", accountId, estimateUsd: 0.1 }, { now: NOW })).toMatchObject({ status: "reserved" });
    expect(await reconcile(LAB, accountId, fakeCloud([expired], { denyList: true }).adapter, { now: NOW })).toMatchObject({ accountQuarantined: true, deleted: [] });
  });

  it("rebuilds the inventory from tags after lost CMS state, deleting only experiments it can prove it ran", async () => {
    // The CMS approved and applied exp-lambda-1 here, then lost its inventory (restored backup without the rows).
    const fixture = JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8")) as Record<string, unknown>;
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: sourceDigest([]), plan: fixture }, { registry: REGISTRY, now: NOW });
    await approvePlan(OWNER, approval.id, 60, { now: NOW, registry: REGISTRY });
    await markApplied(OWNER, approval.id);
    const ours = fn("moks-lab-exp-lambda-1-hello", labTags(EXP, PAST));
    const oursLive = fn("moks-lab-exp-lambda-1-other", labTags(EXP, FUTURE));
    const unknown = fn("moks-lab-exp-ghost-1-x", labTags("exp-ghost-1", PAST));
    const foreign = fn("prod-like-thing", { Name: "keep me" });
    const cloud = fakeCloud([ours, oursLive, unknown, foreign]);
    const report = await reconcile(LAB, accountId, cloud.adapter, { now: NOW });
    expect(report).toMatchObject({ rebuilt: true, deleted: [ours.id], kept: [oursLive.id], unknown: [unknown.id], untouched: 1 });
    expect(cloud.held().sort()).toEqual([oursLive.id, unknown.id, foreign.id].sort());
    const rows = await db.select().from(schema.labCloudResource);
    expect(rows.map((r) => r.source)).toEqual(["rebuilt", "rebuilt", "rebuilt"]);
  });

  it("the cloud-side sweep works with K3s down: by tags only, verified and expired", async () => {
    setDbForTests(undefined); // no CMS database at all
    const resources = [fn("a", labTags(EXP, PAST)), fn("b", labTags(EXP, FUTURE)), fn("c", { "moks:owner": "moks-lab" }), fn("d", { team: "x" })];
    const cloud = fakeCloud(resources);
    const out = await cloudSideSweep(cloud.adapter, { accountRef: SANDBOX, regions: ["eu-central-1"] }, NOW);
    expect(out.deleted).toEqual([resources[0]!.id]);
    expect(out.skipped).toHaveLength(3);
    expect(cloud.held()).toHaveLength(3);
  });
});

describe("audit trail, page, API and migration 0126 (KAN-210)", () => {
  it("keeps the Lab cloud audit append-only, except an erasure of the actor", async () => {
    await setKillSwitch(OWNER, false, "first entry");
    await expect(db.execute(sql`update lab_cloud_audit set action = 'x'`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/append-only/) } });
    await expect(db.execute(sql`delete from lab_cloud_audit`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/append-only/) } });
    await expect(db.execute(sql`truncate lab_cloud_audit`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/append-only/) } });
    await db.execute(sql`update lab_cloud_audit set actor = 'erased user' where actor = 'owner@example.com'`);
    expect((await cloudAudits()).length).toBeGreaterThan(0);
  });

  it("shows switch, budgets, reservations, quarantine and resources on the Lab page; admin-only API", async () => {
    await reserve(LAB, { experimentId: "exp-review-1", accountId }, { now: NOW });
    const partial = fn("moks-lab-exp-lambda-1-half", { "moks:owner": "moks-lab" });
    await reconcile(LAB, accountId, fakeCloud([partial]).adapter, { now: NOW });
    const html = renderToStaticMarkup(
      LabCloudSpend({ data: { accounts: await listAccounts(), broker: { enabled: false, missing: [], audience: "sts.amazonaws.com", sessionSeconds: 900 }, registry: { version: 1, sandbox: 0, production: 0 }, error: null, approvals: [], policyVersion: "lab-infra/v1", approvalsError: null, spend: await spendView(NOW), killSwitch: await killSwitchState(), provisioningFlag: false, spendError: null } }),
    );
    expect(html).toContain("Cloud spend, resources and cleanup");
    expect(html).toContain("Turn provisioning on");
    expect(html).toContain("team-a");
    expect(html).toMatch(/needs review/i);
    expect(html).toContain("Set estimate");
    expect(html).toContain("Incomplete Lab tags");
    currentUser = { ...ADMIN, role: "author" };
    const res = await controlRoute.PUT(new Request("https://jithendar.com/api/admin/lab/cloud/control", { method: "PUT", headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, body: JSON.stringify({ enabled: true, reason: "try" }) }));
    expect(res.status).toBe(403);
    expect((await killSwitchState()).enabled).toBe(false);
  });

  it("documents the alerts, runbooks and the cloud-side expiry design", () => {
    const alerts = readFileSync(path.resolve("docs/seo/prometheus-alerts.yml"), "utf8");
    const doc = readFileSync(path.resolve("docs/seo/decisions/D-415-lab-cloud-spend-audit-and-cleanup.md"), "utf8");
    for (const a of ["LabCloudResourceQuarantined", "LabCloudAccountQuarantined", "LabCloudCleanupOverdue", "LabCloudSpendNeedsReview"]) expect(alerts).toContain(`alert: ${a}`);
    for (const anchor of ["runbook-resource-quarantined", "runbook-account-quarantined", "runbook-cleanup-overdue", "runbook-spend-needs-review"]) {
      expect(alerts).toContain(`D-415-lab-cloud-spend-audit-and-cleanup.md#${anchor}`);
      expect(doc).toContain(`### Runbook: ${anchor.replace("runbook-", "").replaceAll("-", " ")}`);
    }
    expect(doc).toMatch(/aws:ResourceTag\/moks:owner/);
  });

  it("refuses to roll back while resources are not cleaned up, keeps the audit, and applies twice", async () => {
    const statements = (file: string) =>
      readFileSync(file, "utf8")
        .split("--> statement-breakpoint")
        .map((x) => x.trim())
        .filter(Boolean);
    const UP = path.resolve(migrationsDir(), "0126_lab_cloud_spend.sql");
    const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0126_lab_cloud_spend.down.sql");
    const run = async (file: string) => {
      for (const s of statements(file)) await db.execute(sql.raw(s));
    };
    const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;
    await run(UP); // idempotent
    const live = fn("moks-lab-exp-lambda-1-new", labTags(EXP, FUTURE));
    await recordApplied(LAB, accountId, EXP, [live]);
    await expect(run(DOWN)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/still lists Lab resources/) } });
    await db.update(schema.labCloudResource).set({ state: "deleted", deletedAt: NOW });
    await run(DOWN);
    for (const t of ["lab_cloud_budget", "lab_cloud_reservation", "lab_cloud_charge", "lab_cloud_resource"]) expect(await hasTable(t)).toBe(false);
    expect(await hasTable("lab_cloud_audit")).toBe(true);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from lab_cloud_audit`))[0]).toMatchObject({ n: expect.any(Number) });
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0126_lab_cloud_spend.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("lab_cloud_reservation")).toBe(true);
  });
});
