import { and, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "@/lib/audit";
import { log } from "@/lib/log";
import { recordLabCloudIssued, recordLabCloudRefusal } from "@/lib/metrics";
import { brokerConfig, federationGaps, readJwks, readToken, type BrokerConfig } from "./config";
import { EXPERIMENT_RE, MAX_SESSION_SECONDS, MIN_SESSION_SECONDS, PROVIDER_CAPABILITIES, SANDBOX_REGISTRY, TENANT_RE, registryVerdict, type ConnectionStatus, type Provider, type SandboxRegistry } from "./model";
import { verifyWorkloadToken, type Jwks } from "./oidc";
import { redact } from "./redact";
import { adapterFor, type CloudIdentity, type CloudIdentityAdapter, type TemporaryCredentials } from "./sts";
import { stateBucketName, statePrefix } from "@/lib/lab-experiments/lifecycle/state";

/**
 * The Lab's cloud credential broker (KAN-208, D-413). A trusted, server-side component of the CMS, separate from anything
 * that runs generated code: Lab pods never hold the workload identity token, never call this module and never receive
 * credentials from it. Only the apply path of an approved, policy-checked plan (D-414, apply-gate.ts) asks for a session.
 *
 * For each request the broker refuses unless every one of these holds, in this order, and calls nothing on a refusal:
 * the broker is switched on (LAB_CLOUD_CREDENTIALS=on, default off); the experiment id, tenant and region are valid and
 * the experiment is not revoked; the account exists, is an AWS account (Azure and GCP: unsupported), is enabled (an admin
 * approved it), is a sandbox, serves this tenant and allows this region; the version-controlled sandbox registry lists
 * it for this tenant and does not list it as production; the broker's federation settings are complete; and its own
 * projected service-account token has the configured issuer, audience and subject, a valid signature and is not
 * expired. Then it asks STS for a session of at most an hour, narrowed by a session policy to the experiment and region,
 * and checks the identity STS reports against the registered account; a different or production account is refused and
 * its credentials dropped. Each issued session is recorded (never its credentials) and audit-logged; refusals count in
 * moks_lab_cloud_credential_refusals_total. Nothing here logs credential material (redact.ts).
 */

export type BrokerActor = { id?: string | null; label: string };
export type BrokerDeps = {
  config?: BrokerConfig;
  registry?: SandboxRegistry;
  adapter?: (provider: Provider) => CloudIdentityAdapter;
  token?: () => Promise<string>;
  jwks?: () => Promise<Jwks>;
  now?: () => Date;
};
/**
 * purpose "cleanup" (D-441): a session for destroy only. It is issued after the experiment was revoked or its account
 * quarantined (a hard limit, a kill switch, a failed run), because what an experiment left must still be removed; its
 * session policy can only read and delete the experiment's own resources and state, never create or attach anything.
 */
export type IssueRequest = { accountId: string; experimentId: string; tenant: string; region: string; durationSeconds?: number; purpose?: "experiment" | "cleanup" };
export type BrokerRefusal =
  | "disabled" | "invalid_request" | "experiment_revoked" | "unknown_account" | "unsupported" | "account_not_enabled" | "region_not_allowed" | "wrong_tenant"
  | "production_account" | "not_in_registry" | "trust_missing" | "token_invalid" | "identity_mismatch" | "lifetime_too_long" | "sts_error" | "account_quarantined";
export type Issued = { ok: true; credentials: TemporaryCredentials; identity: CloudIdentity; sessionId: string; sessionName: string; expiresAt: Date };
export type Refused = { ok: false; reason: BrokerRefusal; detail: string };

type AccountRow = typeof schema.labCloudAccount.$inferSelect;

export const sessionName = (experimentId: string) => `moks-lab-${experimentId}`.slice(0, 64);

/** The permissions boundary every role an experiment creates must carry (k8s-deployments lab-sandbox-aws module). */
export const LAB_BOUNDARY_POLICY = "moks-lab-boundary";
/** The only managed policy an experiment may attach to its roles: Lambda's basic execution (logs only). */
export const LAMBDA_BASIC_EXECUTION = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole";
/** Reads that cannot name one resource (lists, account settings): the only actions the session allows on "*". */
export const READ_ONLY_ACCOUNT_WIDE = ["lambda:ListFunctions", "lambda:GetAccountSettings", "logs:DescribeLogGroups", "tag:GetResources"] as const;
/** Creates that must carry moks:owner=moks-lab in the call itself, so cleanup can always find what an experiment made. */
export const TAGGED_CREATES = ["lambda:CreateFunction", "logs:CreateLogGroup", "iam:CreateRole"] as const;

/**
 * The session policy: STS intersects it with the role's own policy, so a session can never do more than both allow.
 * An experiment session may manage only its own Lambda functions and log groups (moks-lab-<experiment>-*, D-441) in its
 * region, must tag what it creates with moks:owner=moks-lab, may read account-wide only what cannot name one resource, and roles named
 * moks-lab-<experiment>-* only when each carries the moks-lab-boundary permissions boundary, may attach only Lambda's
 * basic execution policy, may pass those roles only to Lambda, and may never write inline role policies. It may read and
 * write only its own experiment's Terraform state and lock file (KAN-213, D-418). It may never
 * open a function URL without authentication, grant a function to everyone, create users, access keys or login
 * profiles, change a trust or boundary, touch Organizations or the account, or assume another role. The connection
 * test's session may only read its own identity.
 */
export function sessionPolicy(x: { accountRef: string; region: string; experimentId: string; identityOnly?: boolean; cleanup?: boolean }): string {
  if (x.identityOnly) return JSON.stringify({ Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["sts:GetCallerIdentity"], Resource: "*" }] });
  if (x.cleanup) return cleanupSessionPolicy(x);
  const roles = `arn:aws:iam::${x.accountRef}:role/moks-lab-${x.experimentId}-*`;
  const boundary = `arn:aws:iam::${x.accountRef}:policy/${LAB_BOUNDARY_POLICY}`;
  // KAN-188 WS4 (D-441): Lambda and Logs only on this experiment's own names, in its region, as the AWS module's broker
  // role allows (k8s-deployments terraform/modules/lab-sandbox-aws); only list and settings reads name "*".
  const functions = `arn:aws:lambda:${x.region}:${x.accountRef}:function:moks-lab-${x.experimentId}-*`;
  const logGroups = `arn:aws:logs:${x.region}:${x.accountRef}:log-group:/aws/lambda/moks-lab-${x.experimentId}-*`;
  return JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "ExperimentInRegion",
        Effect: "Allow",
        Action: ["lambda:*", "logs:CreateLogGroup", "logs:DeleteLogGroup", "logs:PutRetentionPolicy", "logs:TagResource", "logs:UntagResource", "logs:ListTagsForResource", "logs:ListTagsLogGroup"],
        Resource: [functions, `${functions}:*`, logGroups, `${logGroups}:*`],
        Condition: { StringEquals: { "aws:RequestedRegion": x.region } },
      },
      {
        Sid: "ReadOnlyInRegion",
        Effect: "Allow",
        Action: [...READ_ONLY_ACCOUNT_WIDE],
        Resource: "*",
        Condition: { StringEquals: { "aws:RequestedRegion": x.region } },
      },
      { Sid: "Identity", Effect: "Allow", Action: ["sts:GetCallerIdentity"], Resource: "*" },
      {
        Sid: "TagOnCreate",
        Effect: "Deny",
        Action: [...TAGGED_CREATES],
        Resource: "*",
        Condition: { StringNotEquals: { "aws:RequestTag/moks:owner": "moks-lab" } },
      },
      {
        Sid: "ExperimentRolesOnly",
        Effect: "Allow",
        Action: ["iam:GetRole", "iam:TagRole", "iam:UntagRole", "iam:ListRoleTags", "iam:DeleteRole", "iam:DetachRolePolicy", "iam:ListAttachedRolePolicies", "iam:ListRolePolicies", "iam:ListInstanceProfilesForRole"],
        Resource: roles,
      },
      {
        Sid: "ExperimentStateOnly",
        Effect: "Allow",
        Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
        Resource: `arn:aws:s3:::${stateBucketName(x.accountRef)}/${statePrefix(x.experimentId)}*`,
      },
      {
        Sid: "ExperimentStateList",
        Effect: "Allow",
        Action: ["s3:ListBucket"],
        Resource: `arn:aws:s3:::${stateBucketName(x.accountRef)}`,
        Condition: { StringLike: { "s3:prefix": [`${statePrefix(x.experimentId)}*`] } },
      },
      {
        Sid: "ExperimentRolesWithBoundary",
        Effect: "Allow",
        Action: ["iam:CreateRole"],
        Resource: roles,
        Condition: { StringEquals: { "iam:PermissionsBoundary": boundary } },
      },
      {
        Sid: "LambdaBasicExecutionOnly",
        Effect: "Allow",
        Action: ["iam:AttachRolePolicy"],
        Resource: roles,
        Condition: { ArnEquals: { "iam:PolicyARN": LAMBDA_BASIC_EXECUTION } },
      },
      {
        Sid: "PassToLambdaOnly",
        Effect: "Allow",
        Action: ["iam:PassRole"],
        Resource: roles,
        Condition: { StringEquals: { "iam:PassedToService": "lambda.amazonaws.com" } },
      },
      {
        Sid: "NoPublicFunctionUrl",
        Effect: "Deny",
        Action: ["lambda:CreateFunctionUrlConfig", "lambda:UpdateFunctionUrlConfig"],
        Resource: "*",
        Condition: { StringEquals: { "lambda:FunctionUrlAuthType": "NONE" } },
      },
      {
        Sid: "NoPublicInvoke",
        Effect: "Deny",
        Action: ["lambda:AddPermission"],
        Resource: "*",
        Condition: { StringEquals: { "lambda:Principal": "*" } },
      },
      {
        Sid: "NeverEscalate",
        Effect: "Deny",
        Action: [
          "iam:CreateUser", "iam:CreateAccessKey", "iam:CreateLoginProfile", "iam:UpdateAssumeRolePolicy", "iam:AttachUserPolicy", "iam:PutUserPolicy",
          "iam:PutRolePolicy", "iam:PutRolePermissionsBoundary", "iam:DeleteRolePermissionsBoundary", "iam:CreatePolicy", "iam:CreatePolicyVersion",
          "organizations:*", "account:*", "sts:AssumeRole",
        ],
        Resource: "*",
      },
    ],
  });
}

/** D-441: destroy only. Reads, and deletes of the experiment's own functions, log groups, roles and state. */
export function cleanupSessionPolicy(x: { accountRef: string; region: string; experimentId: string }): string {
  const roles = `arn:aws:iam::${x.accountRef}:role/moks-lab-${x.experimentId}-*`;
  const functions = `arn:aws:lambda:${x.region}:${x.accountRef}:function:moks-lab-${x.experimentId}-*`;
  const logGroups = `arn:aws:logs:${x.region}:${x.accountRef}:log-group:/aws/lambda/moks-lab-${x.experimentId}-*`;
  const region = { StringEquals: { "aws:RequestedRegion": x.region } };
  return JSON.stringify({
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "DeleteExperimentFunctions",
        Effect: "Allow",
        Action: ["lambda:Get*", "lambda:List*", "lambda:DeleteFunction", "lambda:DeleteFunctionUrlConfig", "lambda:DeleteFunctionConcurrency", "lambda:DeleteFunctionEventInvokeConfig", "lambda:RemovePermission"],
        Resource: [functions, `${functions}:*`],
        Condition: region,
      },
      {
        Sid: "DeleteExperimentLogGroups",
        Effect: "Allow",
        Action: ["logs:DeleteLogGroup", "logs:ListTagsForResource", "logs:ListTagsLogGroup"],
        Resource: [logGroups, `${logGroups}:*`],
        Condition: region,
      },
      { Sid: "ReadOnlyInRegion", Effect: "Allow", Action: [...READ_ONLY_ACCOUNT_WIDE], Resource: "*", Condition: region },
      { Sid: "Identity", Effect: "Allow", Action: ["sts:GetCallerIdentity"], Resource: "*" },
      {
        Sid: "DeleteExperimentRoles",
        Effect: "Allow",
        Action: ["iam:GetRole", "iam:ListRoleTags", "iam:ListAttachedRolePolicies", "iam:ListRolePolicies", "iam:ListInstanceProfilesForRole", "iam:DetachRolePolicy", "iam:DeleteRole"],
        Resource: roles,
      },
      {
        Sid: "ExperimentStateOnly",
        Effect: "Allow",
        Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
        Resource: `arn:aws:s3:::${stateBucketName(x.accountRef)}/${statePrefix(x.experimentId)}*`,
      },
      {
        Sid: "ExperimentStateList",
        Effect: "Allow",
        Action: ["s3:ListBucket"],
        Resource: `arn:aws:s3:::${stateBucketName(x.accountRef)}`,
        Condition: { StringLike: { "s3:prefix": [`${statePrefix(x.experimentId)}*`] } },
      },
      {
        Sid: "NeverCreate",
        Effect: "Deny",
        Action: [
          "lambda:CreateFunction", "lambda:UpdateFunctionCode", "lambda:UpdateFunctionConfiguration", "lambda:InvokeFunction", "lambda:AddPermission",
          "lambda:CreateFunctionUrlConfig", "logs:CreateLogGroup", "iam:CreateRole", "iam:AttachRolePolicy", "iam:PassRole", "iam:PutRolePolicy",
          "iam:CreateUser", "iam:CreateAccessKey", "iam:UpdateAssumeRolePolicy", "iam:CreatePolicy", "organizations:*", "account:*", "sts:AssumeRole",
        ],
        Resource: "*",
      },
    ],
  });
}

function refuse(reason: BrokerRefusal, detail: string, fields: Record<string, unknown> = {}): Refused {
  recordLabCloudRefusal(reason);
  log.warn("lab cloud credentials refused", redact({ operation: "lab_cloud_broker", outcome: reason, ...fields }));
  return { ok: false, reason, detail };
}

async function setConnection(id: string, status: ConnectionStatus, detail: Record<string, unknown>, at: Date) {
  const db = await getDb();
  await db.update(schema.labCloudAccount).set({ connectionStatus: status, connectionDetail: redact(detail), lastCheckedAt: at }).where(eq(schema.labCloudAccount.id, id));
}

const defaults = (deps: BrokerDeps) => {
  const config = deps.config ?? brokerConfig();
  return {
    config,
    registry: deps.registry ?? SANDBOX_REGISTRY,
    adapter: deps.adapter ?? ((p: Provider) => adapterFor(p)),
    token: deps.token ?? (() => readToken(config.tokenFile ?? "")),
    jwks: deps.jwks ?? (() => readJwks(config.jwksFile ?? "")),
    now: deps.now ?? (() => new Date()),
  };
};

/** The checks shared by issuance and the connection test, up to and including the token. */
async function preflight(
  account: AccountRow,
  req: { experimentId: string; tenant: string; region: string; purpose: "experiment" | "cleanup" | "connection_test" },
  d: ReturnType<typeof defaults>,
): Promise<Refused | { ok: true; token: string }> {
  const at = { account: account.accountRef, experiment: req.experimentId, purpose: req.purpose };
  const provider = account.provider as Provider;
  if (PROVIDER_CAPABILITIES[provider]?.federation !== "supported") {
    await setConnection(account.id, "unsupported", { reason: PROVIDER_CAPABILITIES[provider]?.detail ?? "unknown provider" }, d.now());
    return refuse("unsupported", PROVIDER_CAPABILITIES[provider]?.detail ?? `Unknown provider ${account.provider}.`, at);
  }
  if (req.purpose === "experiment" && account.status !== "enabled") return refuse("account_not_enabled", `The account is ${account.status}: only an enabled (approved) account gets sessions.`, at);
  if (account.status === "revoked") return refuse("account_not_enabled", "The account is revoked.", at);
  if (req.purpose === "experiment" && account.quarantinedAt) return refuse("account_quarantined", `The account is quarantined (D-415): ${account.quarantineReason ?? "no reason recorded"}.`, at);
  if (!account.isSandbox) return refuse("production_account", "Only sandbox accounts are used.", at);
  if (account.scope !== req.tenant) return refuse("wrong_tenant", `The account serves tenant ${account.scope}, not ${req.tenant}.`, at);
  if (!account.regions.includes(req.region)) return refuse("region_not_allowed", `Region ${req.region} is not allowed for this account (${account.regions.join(", ") || "none"}).`, at);
  const v = registryVerdict(d.registry, account);
  if (!v.ok) {
    if (v.reason === "production_account") {
      await setConnection(account.id, "production_account", { reason: v.detail }, d.now());
      await audit({ id: null, label: "lab-cloud-broker" }, "lab.cloud.production_refused", account.id, { account: account.accountRef, experiment: req.experimentId }, { severity: "critical" });
    }
    return refuse(v.reason, v.detail, at);
  }
  if (!account.trustRef) {
    await setConnection(account.id, "trust_missing", { reason: "no role ARN recorded" }, d.now());
    return refuse("trust_missing", "Trust missing: no IAM role ARN is recorded for this account.", at);
  }
  const gaps = federationGaps(d.config);
  if (gaps.length) {
    await setConnection(account.id, "trust_missing", { reason: "broker federation settings missing", missing: gaps }, d.now());
    return refuse("trust_missing", `Trust missing: the broker has no workload identity configured (${gaps.join(", ")}).`, at);
  }
  let token: string;
  let jwks: Jwks;
  try {
    [token, jwks] = await Promise.all([d.token(), d.jwks()]);
  } catch {
    await setConnection(account.id, "trust_missing", { reason: "the token or JWKS file could not be read" }, d.now());
    return refuse("trust_missing", "Trust missing: the projected token or the issuer's keys could not be read.", at);
  }
  const check = verifyWorkloadToken(token, { issuer: d.config.issuer!, audience: d.config.audience, subject: d.config.subject, jwks, now: d.now() });
  if (!check.ok) return refuse("token_invalid", `The workload identity token was refused: ${check.reason.replace(/_/g, " ")}.`, { ...at, token: check.reason });
  return { ok: true, token };
}

async function loadAccount(id: string): Promise<AccountRow | null> {
  const db = await getDb();
  const [row] = await db.select().from(schema.labCloudAccount).where(eq(schema.labCloudAccount.id, id));
  return row ?? null;
}

/** Ask STS and check the identity it reports; on any mismatch the credentials are dropped here. */
async function exchange(account: AccountRow, token: string, req: { experimentId: string; region: string; durationSeconds: number; identityOnly: boolean; cleanup?: boolean }, d: ReturnType<typeof defaults>) {
  const at = { account: account.accountRef, experiment: req.experimentId };
  const res = await d.adapter(account.provider as Provider).assume({
    roleArn: account.trustRef!,
    webIdentityToken: token,
    sessionName: sessionName(req.experimentId),
    durationSeconds: req.durationSeconds,
    region: req.region,
    sessionPolicy: sessionPolicy({ accountRef: account.accountRef, region: req.region, experimentId: req.experimentId, identityOnly: req.identityOnly, cleanup: req.cleanup }),
  });
  if (!res.ok) {
    if (res.error === "trust_missing") {
      await setConnection(account.id, "trust_missing", { code: res.code, message: res.message }, d.now());
      return refuse("trust_missing", `Trust missing: STS refused the workload identity (${res.code}). Check the account's OIDC identity provider and the role's trust policy.`, { ...at, code: res.code });
    }
    if (res.error === "unsupported") return refuse("unsupported", res.message, at);
    if (res.error === "invalid_token") return refuse("token_invalid", `STS refused the token (${res.code}).`, { ...at, code: res.code });
    await setConnection(account.id, "error", { code: res.code, message: res.message }, d.now());
    return refuse("sts_error", `STS did not issue a session (${res.code}).`, { ...at, code: res.code });
  }
  const now = d.now();
  if (res.credentials.expiration.getTime() > now.getTime() + MAX_SESSION_SECONDS * 1000 + 60_000) return refuse("lifetime_too_long", "STS issued a session longer than an hour; it is not used.", at);
  const reported = { provider: account.provider, accountRef: res.identity.account, scope: account.scope };
  const verdict = registryVerdict(d.registry, reported);
  if (res.identity.account !== account.accountRef || (!verdict.ok && verdict.reason === "production_account")) {
    const production = !verdict.ok && verdict.reason === "production_account";
    await setConnection(account.id, production ? "production_account" : "identity_mismatch", { reported: res.identity.account, expected: account.accountRef }, now);
    await audit({ id: null, label: "lab-cloud-broker" }, production ? "lab.cloud.production_refused" : "lab.cloud.identity_mismatch", account.id, { expected: account.accountRef, reported: res.identity.account, experiment: req.experimentId }, { severity: "critical" });
    return refuse(production ? "production_account" : "identity_mismatch", `STS answered for account ${res.identity.account}, not ${account.accountRef}: the session is dropped.`, { ...at, reported: res.identity.account });
  }
  return { ok: true as const, credentials: res.credentials, identity: res.identity };
}

/** Issue a short-lived session for one experiment. The caller hands the credentials to the apply step only. */
export async function issueCredentials(actor: BrokerActor, req: IssueRequest, deps: BrokerDeps = {}): Promise<Issued | Refused> {
  const d = defaults(deps);
  if (!d.config.enabled) return refuse("disabled", "Lab cloud credentials are off (LAB_CLOUD_CREDENTIALS is not on).", { experiment: req.experimentId });
  if (!EXPERIMENT_RE.test(req.experimentId) || !TENANT_RE.test(req.tenant) || !/^[a-z0-9-]{3,30}$/.test(req.region)) return refuse("invalid_request", "Invalid experiment id, tenant or region.");
  const db = await getDb();
  const cleanup = req.purpose === "cleanup";
  const [revoked] = await db.select().from(schema.labCloudRevocation).where(eq(schema.labCloudRevocation.experimentId, req.experimentId));
  if (revoked && !cleanup) return refuse("experiment_revoked", `Experiment ${req.experimentId} is revoked: no new session.`, { experiment: req.experimentId });
  const account = await loadAccount(req.accountId);
  if (!account) return refuse("unknown_account", "No such cloud account.", { experiment: req.experimentId });
  const pre = await preflight(account, { ...req, purpose: cleanup ? "cleanup" : "experiment" }, d);
  if (!pre.ok) return pre;
  const duration = Math.min(MAX_SESSION_SECONDS, Math.max(MIN_SESSION_SECONDS, Math.round(req.durationSeconds ?? d.config.sessionSeconds)));
  const got = await exchange(account, pre.token, { experimentId: req.experimentId, region: req.region, durationSeconds: duration, identityOnly: false, cleanup }, d);
  if (!got.ok) return got;
  const now = d.now();
  const expiresAt = new Date(Math.min(got.credentials.expiration.getTime(), now.getTime() + MAX_SESSION_SECONDS * 1000));
  const name = sessionName(req.experimentId);
  const saved = await db.transaction(async (tx) => {
    // A revocation that landed while STS answered still wins: the credentials are dropped.
    const [late] = await tx.select().from(schema.labCloudRevocation).where(eq(schema.labCloudRevocation.experimentId, req.experimentId));
    if (late && !cleanup) return null;
    const [row] = await tx.insert(schema.labCloudSession).values({ accountId: account.id, experimentId: req.experimentId, tenant: req.tenant, sessionName: name, region: req.region, issuedAt: now, expiresAt }).returning();
    await tx.update(schema.labCloudAccount).set({ connectionStatus: "ok", connectionDetail: { identity: got.identity.account }, lastCheckedAt: now }).where(eq(schema.labCloudAccount.id, account.id));
    await audit(actor, "lab.cloud.session.issue", account.id, { account: account.accountRef, experiment: req.experimentId, tenant: req.tenant, region: req.region, session: name, expiresAt: expiresAt.toISOString(), purpose: cleanup ? "cleanup" : "experiment" }, { db: tx });
    return row!;
  });
  if (!saved) return refuse("experiment_revoked", `Experiment ${req.experimentId} was revoked while the session was issued: it is dropped.`, { experiment: req.experimentId });
  recordLabCloudIssued(account.provider, cleanup ? "cleanup" : "experiment");
  log.info("lab cloud session issued", redact({ operation: "lab_cloud_broker", outcome: "issued", account: account.accountRef, experiment: req.experimentId, region: req.region, expiresAt: expiresAt.toISOString() }));
  return { ok: true, credentials: got.credentials, identity: got.identity, sessionId: saved.id, sessionName: name, expiresAt };
}

export type ConnectionResult = { ok: boolean; status: ConnectionStatus | "disabled"; detail: string; identity?: string };

/**
 * Connection test: present the workload identity for the account's role with a session policy that allows only reading
 * the caller's identity, compare the account STS reports with the one recorded, store the outcome, and drop the
 * credentials. It provisions nothing and records no session. Off like everything else until LAB_CLOUD_CREDENTIALS=on.
 */
export async function testConnection(actor: BrokerActor, accountId: string, deps: BrokerDeps = {}): Promise<ConnectionResult> {
  const d = defaults(deps);
  const account = await loadAccount(accountId);
  if (!account) return { ok: false, status: "error", detail: "No such cloud account." };
  if (!d.config.enabled && PROVIDER_CAPABILITIES[account.provider as Provider]?.federation === "supported") {
    await audit(actor, "lab.cloud.account.test", account.id, { account: account.accountRef, status: "disabled", ok: false });
    return { ok: false, status: "disabled", detail: "Lab cloud credentials are off (LAB_CLOUD_CREDENTIALS is not on): nothing was called." };
  }
  const region = account.regions[0] ?? "";
  const pre = await preflight(account, { experimentId: "connection-test", tenant: account.scope, region, purpose: "connection_test" }, d);
  let result: ConnectionResult;
  if (!pre.ok) {
    const fresh = await loadAccount(accountId);
    result = { ok: false, status: (fresh?.connectionStatus as ConnectionStatus) ?? "error", detail: pre.detail };
  } else {
    const got = await exchange(account, pre.token, { experimentId: "connection-test", region, durationSeconds: MIN_SESSION_SECONDS, identityOnly: true }, d);
    if (got.ok) {
      await setConnection(account.id, "ok", { identity: got.identity.account, arn: got.identity.arn }, d.now());
      recordLabCloudIssued(account.provider, "connection_test");
      result = { ok: true, status: "ok", detail: `STS answered for account ${got.identity.account}, as recorded. Nothing was provisioned.`, identity: got.identity.account };
    } else {
      const fresh = await loadAccount(accountId);
      result = { ok: false, status: (fresh?.connectionStatus as ConnectionStatus) ?? "error", detail: got.detail };
    }
  }
  await audit(actor, "lab.cloud.account.test", account.id, { account: account.accountRef, status: result.status, ok: result.ok });
  return result;
}

/** Refuse every new session for an experiment and mark its recorded sessions revoked. */
export async function revokeExperiment(actor: BrokerActor, experimentId: string, reason: string): Promise<{ sessions: number }> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.insert(schema.labCloudRevocation).values({ experimentId, reason, revokedBy: actor.label }).onConflictDoNothing();
    const rows = await tx
      .update(schema.labCloudSession)
      .set({ revokedAt: new Date(), revokedBy: actor.label })
      .where(and(eq(schema.labCloudSession.experimentId, experimentId), isNull(schema.labCloudSession.revokedAt)))
      .returning({ id: schema.labCloudSession.id });
    await audit(actor, "lab.cloud.experiment.revoke", experimentId, { reason, sessions: rows.length }, { db: tx, severity: "notice" });
    return { sessions: rows.length };
  });
}
