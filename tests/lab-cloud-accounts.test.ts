import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { AUDIENCE, FAKE_CREDS, ISSUER, OTHER_SANDBOX, PRODUCTION, REGISTRY, ROLE, SANDBOX, brokerOn, fakeSts, issuer, okAnswer } from "./lab-cloud-helpers";

/**
 * KAN-208 (D-413, migration 0124): cloud sandbox accounts and workload identity federation. Admin-only, audited
 * account records; the credential broker refuses expired, revoked, wrong-audience, production and mismatched
 * identities, keeps tenants apart and narrows each session; nothing logs credential material; the connection test reads
 * identity without provisioning; missing trust is visible and alerted. STS is a fake; no cloud is called.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const listRoute = await import("@/app/api/admin/lab/cloud/accounts/route");
const oneRoute = await import("@/app/api/admin/lab/cloud/accounts/[id]/route");
const testRoute = await import("@/app/api/admin/lab/cloud/accounts/[id]/test/route");
const revokeRoute = await import("@/app/api/admin/lab/cloud/revocations/route");
const { createAccount, updateAccount, listAccounts } = await import("@/lib/lab-cloud/accounts");
const { issueCredentials, testConnection, revokeExperiment, sessionPolicy } = await import("@/lib/lab-cloud/broker");
const { awsStsAdapter, parseAssumeResponse } = await import("@/lib/lab-cloud/sts");
const { verifyWorkloadToken } = await import("@/lib/lab-cloud/oidc");
const { accountProblems, SANDBOX_REGISTRY } = await import("@/lib/lab-cloud/model");
const { redact } = await import("@/lib/lab-cloud/redact");
const { LabCloudView } = await import("@/app/admin/settings/sections/lab-cloud");
const { renderToStaticMarkup } = await import("react-dom/server");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const WHO = { id: "admin", label: "admin@example.com" };
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

let db: Db;
const oidc = issuer();

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  currentUser = ADMIN;
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const audits = async (prefix: string) => (await db.select().from(schema.auditLog)).filter((a) => a.action.startsWith(prefix));
const account = async (id: string) => (await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, id)))[0]!;

/** A sandbox account for tenant team-a, enabled against the test registry (the one in Git is empty). */
async function enabledAccount(over: Partial<{ accountRef: string; scope: string; trustRef: string; regions: string[] }> = {}) {
  const ref = over.accountRef ?? SANDBOX;
  const a = await createAccount(WHO, { name: "Sandbox A", provider: "aws", accountRef: ref, regions: over.regions ?? ["eu-central-1"], scope: over.scope ?? "team-a", trustRef: over.trustRef ?? `arn:aws:iam::${ref}:role/moks-lab-broker` });
  return updateAccount(WHO, a.id, { action: "enable" }, REGISTRY);
}

const deps = (sts = fakeSts(), token = oidc.token()) => ({ config: brokerOn, registry: REGISTRY, adapter: () => sts.adapter, token: async () => token, jwks: async () => oidc.jwks });
const exp = { experimentId: "exp-lambda-1", tenant: "team-a", region: "eu-central-1" };

describe("migration 0124 (KAN-208)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0124_lab_cloud_account.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0124_lab_cloud_account.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("refuses an unapproved, non-sandbox or malformed account in the database itself, applies twice and rolls back", async () => {
    const ins = (cols: string) => db.execute(sql.raw(`insert into lab_cloud_account (name, provider, account_ref, scope ${cols.split("|")[0]}) values ('x', 'aws', '${SANDBOX}', 'team-a' ${cols.split("|")[1]})`));
    await expect(ins(", status|, 'enabled'")).rejects.toThrow(); // enabled without an approval or role
    await expect(ins(", is_sandbox|, false")).rejects.toThrow();
    await expect(db.execute(sql`insert into lab_cloud_account (name, provider, account_ref, scope) values ('x', 'aws', '12345', 'team-a')`)).rejects.toThrow(); // not 12 digits
    await expect(db.execute(sql`insert into lab_cloud_account (name, provider, account_ref, scope, status, approved_by, approved_at, trust_ref) values ('x', 'azure', 'abc', 't', 'enabled', 'a', now(), 'r')`)).rejects.toThrow(); // only AWS is enabled
    await ins("|");
    await expect(ins("|")).rejects.toThrow(); // one registration per account
    await run(UP);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from lab_cloud_account`))).toEqual([{ n: 1 }]);
    // Later Lab cloud migrations depend on these tables: roll them back first, newest first, as the runbook does.
    const later = ["0139_lab_brand.down.sql", "0131_lab_publication.down.sql", "0130_lab_media.down.sql", "0129_lab_benchmark.down.sql", "0128_lab_experiment_run.down.sql", "0127_lab_experiment.down.sql", "0126_lab_cloud_spend.down.sql", "0125_lab_infra_approval.down.sql"].map((f) => path.resolve(migrationsDir(), "..", "rollback", f)).filter((f) => existsSync(f));
    for (const f of later) await run(f);
    await run(DOWN);
    for (const t of ["lab_cloud_account", "lab_cloud_session", "lab_cloud_revocation"]) expect(await hasTable(t)).toBe(false);
    expect(await hasTable("lab_target")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0124_lab_cloud_account.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("lab_cloud_account")).toBe(true);
  });
});

describe("cloud sandbox account records (KAN-208)", () => {
  it("is for admins only, and records an account pending and audited, with nothing secret accepted", async () => {
    currentUser = AUTHOR;
    expect((await listRoute.GET(req("/api/admin/lab/cloud/accounts"))).status).toBe(403);
    currentUser = ADMIN;
    const created = await listRoute.POST(req("/api/admin/lab/cloud/accounts", "POST", { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: ROLE }));
    expect(created.status).toBe(201);
    const { account: a } = (await created.json()) as { account: { id: string; status: string; inRegistry: boolean } };
    expect(a).toMatchObject({ status: "pending", inRegistry: false }); // the registry in Git is empty
    expect(await audits("lab.cloud.account.create")).toHaveLength(1);
    const leaked = await listRoute.POST(req("/api/admin/lab/cloud/accounts", "POST", { name: "x", provider: "aws", accountRef: OTHER_SANDBOX, regions: [], scope: "team-b", trustRef: `arn:aws:iam::${OTHER_SANDBOX}:role/${FAKE_CREDS.accessKeyId}` }));
    expect(leaked.status).toBe(422);
    expect(accountProblems({ provider: "aws", accountRef: SANDBOX, regions: ["moon-1"], scope: "team-a", trustRef: `arn:aws:iam::${OTHER_SANDBOX}:role/r` })).toEqual(
      expect.arrayContaining([expect.stringContaining("Not aws regions"), expect.stringContaining("another account")]),
    );
    const list = (await (await listRoute.GET(req("/api/admin/lab/cloud/accounts"))).json()) as { broker: { enabled: boolean; missing: string[] }; registry: { version: number } };
    expect(list.broker.enabled).toBe(false); // off by default
    expect(list.registry.version).toBe(SANDBOX_REGISTRY.version);
    expect(SANDBOX_REGISTRY.sandbox).toEqual([]); // no account can be used until the owner adds one in Git
  });

  it("cannot enable an account missing from the sandbox registry, and records Azure and GCP as unsupported", async () => {
    const a = await createAccount(WHO, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: ROLE });
    const res = await oneRoute.PATCH(req(`/api/admin/lab/cloud/accounts/${a.id}`, "PATCH", { action: "enable" }), params(a.id));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toContain("not in the approved sandbox registry");
    const az = await createAccount(WHO, { name: "Azure", provider: "azure", accountRef: "00000000-0000-0000-0000-000000000000", regions: ["westeurope"], scope: "team-a" });
    expect(az).toMatchObject({ supported: false, connectionStatus: "unsupported" });
    await expect(updateAccount(WHO, az.id, { action: "enable" }, REGISTRY)).rejects.toThrow(/Unsupported provider/);
    const enabled = await updateAccount(WHO, a.id, { action: "enable" }, REGISTRY);
    expect(enabled).toMatchObject({ status: "enabled", approvedBy: "admin@example.com", inRegistry: true });
    // A changed role is a new approval.
    expect((await updateAccount(WHO, a.id, { trustRef: `arn:aws:iam::${SANDBOX}:role/other` }, REGISTRY)).status).toBe("pending");
  });

  it("keeps tenants apart: one registration per account, the registry's tenant, and the account's tenant", async () => {
    await enabledAccount();
    await expect(createAccount(WHO, { name: "dup", provider: "aws", accountRef: SANDBOX, regions: [], scope: "team-b" })).rejects.toThrow(/registered already/);
    const b = await createAccount(WHO, { name: "B as A", provider: "aws", accountRef: OTHER_SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${OTHER_SANDBOX}:role/r` });
    await expect(updateAccount(WHO, b.id, { action: "enable" }, REGISTRY)).rejects.toThrow(/tenant team-b, not team-a/);
    const [a] = await listAccounts(REGISTRY);
    const sts = fakeSts();
    const out = await issueCredentials(WHO, { accountId: a!.id, ...exp, tenant: "team-b" }, deps(sts));
    expect(out).toMatchObject({ ok: false, reason: "wrong_tenant" });
    expect(sts.calls).toHaveLength(0);
  });
});

describe("the credential broker (KAN-208)", () => {
  it("issues a short-lived session for a permitted experiment, narrowed to it, recorded without credentials", async () => {
    const a = await enabledAccount();
    const sts = fakeSts();
    const out = await issueCredentials(WHO, { accountId: a.id, ...exp, durationSeconds: 99_999 }, deps(sts));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(3600 * 1000);
    expect(sts.calls[0]).toMatchObject({ roleArn: ROLE, sessionName: "moks-lab-exp-lambda-1", durationSeconds: 3600, region: "eu-central-1" });
    const policy = JSON.parse(sts.calls[0]!.sessionPolicy!) as { Statement: { Effect: string; Action: string[]; Resource: string; Condition?: unknown }[] };
    expect(policy.Statement[0]!.Condition).toEqual({ StringEquals: { "aws:RequestedRegion": "eu-central-1" } });
    const byId = Object.fromEntries((policy.Statement as unknown as { Sid: string }[]).map((st) => [st.Sid, st])) as unknown as Record<string, { Effect: string; Action: string[]; Resource: string; Condition?: Record<string, Record<string, string>> }>;
    expect(byId.ExperimentRolesOnly!.Resource).toBe(`arn:aws:iam::${SANDBOX}:role/moks-lab-exp-lambda-1-*`);
    // Lambda and its logs only on this experiment's own functions and log groups (D-441), never on "*".
    const fns = `arn:aws:lambda:eu-central-1:${SANDBOX}:function:moks-lab-exp-lambda-1-*`;
    expect(byId.ExperimentInRegion!.Resource).toEqual(expect.arrayContaining([fns, `${fns}:*`, `arn:aws:logs:eu-central-1:${SANDBOX}:log-group:/aws/lambda/moks-lab-exp-lambda-1-*`]));
    for (const st of policy.Statement.filter((x) => x.Effect === "Allow" && x.Resource === "*")) {
      expect(st.Action.every((act) => /^(lambda:(List|Get)|logs:Describe|tag:Get|sts:GetCallerIdentity)/.test(act))).toBe(true);
    }
    expect(byId.TagOnCreate).toMatchObject({ Effect: "Deny", Action: ["lambda:CreateFunction", "logs:CreateLogGroup", "iam:CreateRole"], Condition: { StringNotEquals: { "aws:RequestTag/moks:owner": "moks-lab" } } });
    const allowed = policy.Statement.flatMap((s) => (s.Effect === "Allow" ? s.Action : []));
    expect(allowed).not.toContain("iam:*");
    expect(allowed).not.toContain("iam:PutRolePolicy");
    // Least privilege: no role without the boundary, no policy but Lambda's basic execution, no role passed elsewhere.
    expect(byId.ExperimentRolesWithBoundary!.Condition).toEqual({ StringEquals: { "iam:PermissionsBoundary": `arn:aws:iam::${SANDBOX}:policy/moks-lab-boundary` } });
    expect(byId.LambdaBasicExecutionOnly!.Condition!.ArnEquals!["iam:PolicyARN"]).toMatch(/AWSLambdaBasicExecutionRole$/);
    expect(byId.PassToLambdaOnly!.Condition).toEqual({ StringEquals: { "iam:PassedToService": "lambda.amazonaws.com" } });
    expect(byId.NoPublicFunctionUrl!.Condition).toEqual({ StringEquals: { "lambda:FunctionUrlAuthType": "NONE" } });
    expect(byId.NeverEscalate).toMatchObject({ Effect: "Deny", Action: expect.arrayContaining(["iam:CreateAccessKey", "sts:AssumeRole", "organizations:*", "iam:PutRolePolicy", "iam:DeleteRolePermissionsBoundary"]) });
    const sessions = await db.select().from(schema.labCloudSession);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ experimentId: "exp-lambda-1", tenant: "team-a", region: "eu-central-1" });
    const stored = JSON.stringify([sessions, await db.select().from(schema.auditLog), await db.select().from(schema.labCloudAccount)]);
    for (const v of Object.values(FAKE_CREDS)) expect(stored).not.toContain(v);
    expect((await account(a.id)).connectionStatus).toBe("ok");
  });

  it("refuses expired, wrong-audience, wrongly signed and wrong-subject tokens before calling STS", async () => {
    const a = await enabledAccount();
    const other = issuer();
    for (const [token, why] of [
      [oidc.token({ exp: Math.floor(Date.now() / 1000) - 120 }), "expired"],
      [oidc.token({ aud: ["vault"] }), "wrong audience"],
      [oidc.token({ iss: "https://evil.example.test" }), "wrong issuer"],
      [oidc.token({ sub: "system:serviceaccount:lab:sandbox" }), "wrong subject"],
      [other.token(), "bad signature"],
    ] as const) {
      const sts = fakeSts();
      const out = await issueCredentials(WHO, { accountId: a.id, ...exp }, deps(sts, token));
      expect(out).toMatchObject({ ok: false, reason: "token_invalid", detail: expect.stringContaining(why) });
      expect(sts.calls).toHaveLength(0);
    }
    expect(verifyWorkloadToken(oidc.token(), { issuer: ISSUER, audience: AUDIENCE, jwks: oidc.jwks }).ok).toBe(true);
  });

  it("refuses revoked experiments and accounts, and a revocation that lands during issuance", async () => {
    const a = await enabledAccount();
    expect((await issueCredentials(WHO, { accountId: a.id, ...exp }, deps())).ok).toBe(true);
    const res = await revokeRoute.POST(req("/api/admin/lab/cloud/revocations", "POST", { experimentId: exp.experimentId, reason: "test run went wrong" }));
    expect(await res.json()).toMatchObject({ revoked: exp.experimentId, sessions: 1 });
    expect((await db.select().from(schema.labCloudSession))[0]!.revokedAt).not.toBeNull();
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp }, deps())).toMatchObject({ ok: false, reason: "experiment_revoked" });
    // Revoked while STS answered: the credentials are dropped.
    const racing = fakeSts((r) => okAnswer(SANDBOX, r));
    const late = { ...exp, experimentId: "exp-late-1" };
    racing.adapter.assume = async (r) => {
      await revokeExperiment(WHO, "exp-late-1", "stop now");
      return okAnswer(SANDBOX, r);
    };
    expect(await issueCredentials(WHO, { accountId: a.id, ...late }, deps(racing))).toMatchObject({ ok: false, reason: "experiment_revoked" });
    await updateAccount(WHO, a.id, { action: "revoke" }, REGISTRY);
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp, experimentId: "exp-new-1" }, deps())).toMatchObject({ ok: false, reason: "account_not_enabled" });
    await expect(updateAccount(WHO, a.id, { action: "enable" }, REGISTRY)).rejects.toThrow(/stays revoked/);
  });

  it("still issues a delete-only cleanup session after a revocation or a quarantine, never for a revoked account (D-441)", async () => {
    const a = await enabledAccount();
    await revokeExperiment(WHO, exp.experimentId, "hard limit reached");
    await db.update(schema.labCloudAccount).set({ quarantinedAt: new Date(), quarantineReason: "test failure" }).where(eq(schema.labCloudAccount.id, a.id));
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp }, deps())).toMatchObject({ ok: false, reason: "experiment_revoked" });
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp, experimentId: "exp-other-1" }, deps())).toMatchObject({ ok: false, reason: "account_quarantined" });
    const sts = fakeSts();
    const out = await issueCredentials(WHO, { accountId: a.id, ...exp, purpose: "cleanup" }, deps(sts));
    expect(out.ok).toBe(true);
    const policy = JSON.parse(sts.calls[0]!.sessionPolicy!) as { Statement: { Sid: string; Effect: string; Action: string[] }[] };
    const allowed = policy.Statement.flatMap((st) => (st.Effect === "Allow" ? st.Action : []));
    for (const act of ["lambda:CreateFunction", "lambda:UpdateFunctionCode", "lambda:InvokeFunction", "logs:CreateLogGroup", "iam:CreateRole", "iam:AttachRolePolicy", "iam:PassRole", "lambda:*"]) expect(allowed).not.toContain(act);
    expect(allowed).toEqual(expect.arrayContaining(["lambda:DeleteFunction", "logs:DeleteLogGroup", "iam:DetachRolePolicy", "iam:DeleteRole", "s3:DeleteObject"]));
    expect(policy.Statement.find((st) => st.Sid === "NeverCreate")).toMatchObject({ Effect: "Deny", Action: expect.arrayContaining(["lambda:CreateFunction", "iam:PassRole", "sts:AssumeRole"]) });
    expect((await audits("lab.cloud.session.issue")).at(-1)!.detail).toMatchObject({ purpose: "cleanup" });
    await updateAccount(WHO, a.id, { action: "revoke" }, REGISTRY);
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp, purpose: "cleanup" }, deps())).toMatchObject({ ok: false, reason: "account_not_enabled" });
  });

  it("refuses production accounts, from the registry or as reported by STS, and an identity mismatch", async () => {
    const a = await enabledAccount();
    // The registry lists this account as production after it was approved: refused without calling STS.
    const prodRegistry = { ...REGISTRY, production: [...REGISTRY.production, { provider: "aws" as const, accountRef: SANDBOX }] };
    const s1 = fakeSts();
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp }, { ...deps(s1), registry: prodRegistry })).toMatchObject({ ok: false, reason: "production_account" });
    expect(s1.calls).toHaveLength(0);
    // STS answers for the production account (a misconfigured trust): credentials dropped, alerted.
    const s2 = fakeSts((r) => okAnswer(PRODUCTION, r));
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp }, deps(s2))).toMatchObject({ ok: false, reason: "production_account" });
    expect((await account(a.id)).connectionStatus).toBe("production_account");
    const s3 = fakeSts((r) => okAnswer(OTHER_SANDBOX, r));
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp }, deps(s3))).toMatchObject({ ok: false, reason: "identity_mismatch" });
    expect((await account(a.id)).connectionStatus).toBe("identity_mismatch");
    expect(await db.select().from(schema.labCloudSession)).toHaveLength(0);
    expect((await audits("lab.cloud.production_refused")).map((x) => x.severity)).toEqual(["critical", "critical"]);
    expect(await audits("lab.cloud.identity_mismatch")).toHaveLength(1);
  });

  it("is off by default, refuses unsupported providers and regions, and calls nothing then", async () => {
    const a = await enabledAccount();
    const sts = fakeSts();
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp }, { ...deps(sts), config: { ...brokerOn, enabled: false } })).toMatchObject({ ok: false, reason: "disabled" });
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp, region: "us-east-1" }, deps(sts))).toMatchObject({ ok: false, reason: "region_not_allowed" });
    const gcp = await createAccount(WHO, { name: "GCP", provider: "gcp", accountRef: "moks-lab-sandbox", regions: ["europe-west1"], scope: "team-a" });
    expect(await issueCredentials(WHO, { accountId: gcp.id, ...exp, region: "europe-west1" }, deps(sts))).toMatchObject({ ok: false, reason: "unsupported" });
    expect(sts.calls).toHaveLength(0);
    // The default (no deps): LAB_CLOUD_CREDENTIALS is not set.
    expect(await issueCredentials(WHO, { accountId: a.id, ...exp })).toMatchObject({ ok: false, reason: "disabled" });
  });

  it("reports trust missing when the role refuses the identity or the broker has no federation settings, and alerts on it", async () => {
    const a = await enabledAccount();
    const denied = fakeSts(() => ({ ok: false, error: "trust_missing", code: "AccessDenied", message: "Not authorized to perform sts:AssumeRoleWithWebIdentity" }));
    const out = await issueCredentials(WHO, { accountId: a.id, ...exp }, deps(denied));
    expect(out).toMatchObject({ ok: false, reason: "trust_missing", detail: expect.stringContaining("trust policy") });
    expect((await account(a.id)).connectionStatus).toBe("trust_missing");
    const noFederation = await issueCredentials(WHO, { accountId: a.id, ...exp }, { ...deps(), config: { ...brokerOn, issuer: null, tokenFile: null } });
    expect(noFederation).toMatchObject({ ok: false, reason: "trust_missing", detail: expect.stringContaining("LAB_CLOUD_OIDC_ISSUER, LAB_CLOUD_TOKEN_FILE") });
    const { renderMetrics, LAB_CLOUD_REFUSAL_REASONS } = await import("@/lib/metrics");
    const text = await renderMetrics();
    expect(text).toContain('moks_lab_cloud_accounts{connection_status="trust_missing"} 1');
    expect(text).toMatch(/moks_lab_cloud_credential_refusals_total\{reason="trust_missing"\} \d+/);
    expect(LAB_CLOUD_REFUSAL_REASONS).toContain("identity_mismatch");
    const alerts = readFileSync(path.resolve("docs/seo/prometheus-alerts.yml"), "utf8");
    expect(alerts).toContain("alert: LabCloudTrustMissing");
    expect(alerts).toContain("D-413-lab-cloud-sandbox-accounts-and-federation.md#runbook-trust-missing");
    const decision = readFileSync(path.resolve("docs/seo/decisions/D-413-lab-cloud-sandbox-accounts-and-federation.md"), "utf8");
    expect(decision).toMatch(/^### Runbook: trust missing$/m);
  });

  it("tests a connection by reading identity only: no session recorded, nothing provisioned", async () => {
    const a = await enabledAccount();
    const sts = fakeSts();
    vi.stubEnv("LAB_CLOUD_CREDENTIALS", "");
    const off = await testRoute.POST(req(`/api/admin/lab/cloud/accounts/${a.id}/test`, "POST", {}), params(a.id));
    expect(((await off.json()) as { result: { status: string } }).result.status).toBe("disabled");
    const out = await testConnection(WHO, a.id, deps(sts));
    expect(out).toMatchObject({ ok: true, status: "ok", identity: SANDBOX });
    expect(JSON.parse(sts.calls[0]!.sessionPolicy!)).toEqual({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["sts:GetCallerIdentity"], Resource: "*" }] });
    expect(sts.calls[0]!.durationSeconds).toBe(900);
    expect(await db.select().from(schema.labCloudSession)).toHaveLength(0);
    expect(await audits("lab.cloud.account.test")).toHaveLength(2);
    expect(sessionPolicy({ accountRef: SANDBOX, region: "eu-central-1", experimentId: "x", identityOnly: true })).not.toContain("lambda");
  });

  it("never logs credential material or the token", async () => {
    const a = await enabledAccount();
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...x: unknown[]) => void lines.push(x.map(String).join(" ")));
    vi.spyOn(console, "error").mockImplementation((...x: unknown[]) => void lines.push(x.map(String).join(" ")));
    vi.spyOn(console, "warn").mockImplementation((...x: unknown[]) => void lines.push(x.map(String).join(" ")));
    const token = oidc.token();
    expect((await issueCredentials(WHO, { accountId: a.id, ...exp }, deps(fakeSts(), token))).ok).toBe(true);
    await issueCredentials(WHO, { accountId: a.id, ...exp, experimentId: "exp-two-1" }, deps(fakeSts((r) => okAnswer(OTHER_SANDBOX, r)), token));
    await issueCredentials(WHO, { accountId: a.id, ...exp, experimentId: "exp-three-1" }, deps(fakeSts(() => ({ ok: false, error: "error", code: "InternalFailure", message: `echo ${token} ${FAKE_CREDS.accessKeyId}` })), token));
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join("\n") + JSON.stringify(await db.select().from(schema.auditLog)) + JSON.stringify(await db.select().from(schema.labCloudAccount));
    for (const secret of [token, FAKE_CREDS.accessKeyId, FAKE_CREDS.secretAccessKey, FAKE_CREDS.sessionToken]) expect(all).not.toContain(secret);
    expect(redact({ sessionToken: "x", nested: [{ msg: `key ${FAKE_CREDS.accessKeyId}` }] })).toEqual({ sessionToken: "[redacted]", nested: [{ msg: "key [redacted-access-key-id]" }] });
  });
});

describe("the AWS STS adapter (not wired by default)", () => {
  it("posts AssumeRoleWithWebIdentity without signing and reads the identity from the assumed-role ARN", async () => {
    const seen: { url: string; body: string }[] = [];
    const xml = `<AssumeRoleWithWebIdentityResponse><AssumeRoleWithWebIdentityResult><Credentials><AccessKeyId>${FAKE_CREDS.accessKeyId}</AccessKeyId><SecretAccessKey>${FAKE_CREDS.secretAccessKey}</SecretAccessKey><SessionToken>${FAKE_CREDS.sessionToken}</SessionToken><Expiration>2026-12-17T10:00:00Z</Expiration></Credentials><AssumedRoleUser><Arn>arn:aws:sts::${SANDBOX}:assumed-role/moks-lab-broker/moks-lab-x</Arn><AssumedRoleId>AROAFAKE:moks-lab-x</AssumedRoleId></AssumedRoleUser></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`;
    const adapter = awsStsAdapter({ fetchImpl: (async (url: string, init: RequestInit) => (seen.push({ url, body: String(init.body) }), new Response(xml, { status: 200 }))) as unknown as typeof fetch });
    const out = await adapter.assume({ roleArn: ROLE, webIdentityToken: "t.o.k", sessionName: "moks-lab-x", durationSeconds: 900, region: "eu-central-1", sessionPolicy: "{}" });
    expect(out).toMatchObject({ ok: true, identity: { account: SANDBOX } });
    expect(seen[0]!.url).toBe("https://sts.eu-central-1.amazonaws.com/");
    const form = new URLSearchParams(seen[0]!.body);
    expect(Object.fromEntries(form)).toMatchObject({ Action: "AssumeRoleWithWebIdentity", RoleArn: ROLE, DurationSeconds: "900", Policy: "{}" });
    expect(parseAssumeResponse(403, "<ErrorResponse><Error><Code>AccessDenied</Code><Message>Not authorized</Message></Error></ErrorResponse>")).toMatchObject({ ok: false, error: "trust_missing", code: "AccessDenied" });
    expect(parseAssumeResponse(400, "<ErrorResponse><Error><Code>InvalidIdentityToken</Code><Message>No OpenIDConnect provider found</Message></Error></ErrorResponse>")).toMatchObject({ error: "trust_missing" });
    expect(parseAssumeResponse(400, "<ErrorResponse><Error><Code>ExpiredTokenException</Code></Error></ErrorResponse>")).toMatchObject({ error: "invalid_token" });
  });
});

describe("Lab settings page: cloud sandbox accounts (KAN-208)", () => {
  it("draws the accounts with their state, connection and actions, and no credential", async () => {
    const a = await enabledAccount();
    await issueCredentials(WHO, { accountId: a.id, ...exp }, deps(fakeSts(() => ({ ok: false, error: "trust_missing", code: "AccessDenied", message: "no" }))));
    const html = renderToStaticMarkup(
      LabCloudView({ data: { accounts: await listAccounts(REGISTRY), broker: { enabled: false, missing: ["LAB_CLOUD_OIDC_ISSUER"], audience: AUDIENCE, sessionSeconds: 900 }, registry: { version: 7, sandbox: 2, production: 1 }, error: null, approvals: [], policyVersion: "lab-infra/v1", approvalsError: null } }),
    );
    expect(html).toContain("Cloud sandbox accounts (1)");
    expect(html).toContain(`AWS ${SANDBOX}`);
    expect(html).toContain("Trust missing");
    expect(html).toContain("Credentials off");
    expect(html).toContain("Not set: LAB_CLOUD_OIDC_ISSUER");
    expect(html).toContain("Record a sandbox account");
    for (const v of Object.values(FAKE_CREDS)) expect(html).not.toContain(v);
  });
});
