import { z } from "zod";
import registryFile from "./policy/sandbox-registry.json";

/**
 * Cloud sandbox accounts for the Lab (KAN-208, D-413): what an account record is and what may be stored.
 *
 * No secret is ever stored or accepted: an account is its provider, its public id (`accountRef`, 12 digits for AWS),
 * the regions and tenant it serves and the reference of the trust policy (an IAM role ARN) the credential broker
 * assumes with a workload identity token. Credentials are issued per experiment by the broker (broker.ts), last at most
 * an hour and are never written to the database, the audit log or a log line. Only AWS is implemented; Azure and GCP
 * are modelled and recorded as unsupported. An account can be enabled only when it is an approved sandbox listed in the
 * version-controlled registry (policy/sandbox-registry.json, empty by default) and never when it is listed as
 * production.
 */

export const PROVIDERS = ["aws", "azure", "gcp"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const ACCOUNT_STATUSES = ["pending", "enabled", "disabled", "revoked"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
export const CONNECTION_STATUSES = ["unknown", "ok", "trust_missing", "identity_mismatch", "production_account", "unsupported", "error"] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** What each provider's adapter can do now. Unsupported adapters refuse every request without calling anything. */
export const PROVIDER_CAPABILITIES: Record<Provider, { federation: "supported" | "unsupported"; identityRead: boolean; detail: string }> = {
  aws: { federation: "supported", identityRead: true, detail: "STS AssumeRoleWithWebIdentity with the cluster's projected service-account token; temporary credentials, at most 1 hour." },
  azure: { federation: "unsupported", identityRead: false, detail: "unsupported: Azure workload identity federation is modelled only; no adapter is implemented (D-413)." },
  gcp: { federation: "unsupported", identityRead: false, detail: "unsupported: GCP workload identity federation is modelled only; no adapter is implemented (D-413)." },
};

/** STS refuses less than 900 s; the Lab never asks for more than an hour. */
export const MIN_SESSION_SECONDS = 900;
export const MAX_SESSION_SECONDS = 3600;

const NAME_MAX = 80;
export const TENANT_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
/** Experiment ids go into the session name (`moks-lab-<id>`, at most 64 characters for STS). */
export const EXPERIMENT_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const REGION_RE: Record<Provider, RegExp> = {
  aws: /^[a-z]{2}(-gov)?-[a-z]+-\d$/,
  azure: /^[a-z0-9]{3,30}$/,
  gcp: /^[a-z]+-[a-z]+\d$/,
};
const ACCOUNT_REF_RE: Record<Provider, RegExp> = {
  aws: /^\d{12}$/,
  azure: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  gcp: /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/,
};
export const AWS_ROLE_ARN_RE = /^arn:aws:iam::(\d{12}):role\/[A-Za-z0-9+=,.@_/-]{1,512}$/;

/** Text that looks like a credential, refused in any field (an access key id, a private key, a JWT, a password=). */
const SECRET_LIKE = [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./, /(secret|password|token)\s*[=:]/i];
export const looksSecret = (v: string) => SECRET_LIKE.some((re) => re.test(v));

export const createAccountInput = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX),
    provider: z.enum(PROVIDERS),
    accountRef: z.string().trim().min(1).max(64),
    regions: z.array(z.string().trim().max(40)).max(10).default([]),
    scope: z.string().trim().max(40),
    trustRef: z.string().trim().max(600).optional(),
  })
  .strict();
export type CreateAccountInput = z.infer<typeof createAccountInput>;

export const updateAccountInput = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX).optional(),
    regions: z.array(z.string().trim().max(40)).max(10).optional(),
    trustRef: z.string().trim().max(600).nullable().optional(),
    /** enable (records the admin as the approver), disable, or revoke (final: refuses every new session). */
    action: z.enum(["enable", "disable", "revoke"]).optional(),
  })
  .strict();
export type UpdateAccountInput = z.infer<typeof updateAccountInput>;

export const revokeExperimentInput = z.object({ experimentId: z.string().trim().regex(EXPERIMENT_RE, "experimentId: 3 to 48 lowercase letters, digits or hyphens"), reason: z.string().trim().min(3).max(300) }).strict();

export type RegistryEntry = { provider: Provider; accountRef: string; tenant: string; approvedBy?: string; approvedAt?: string; note?: string };
export type SandboxRegistry = { version: number; sandbox: RegistryEntry[]; production: { provider: Provider; accountRef: string; note?: string }[] };

/** The approved sandbox registry in Git (policy/sandbox-registry.json). Tests pass their own. */
export const SANDBOX_REGISTRY: SandboxRegistry = registryFile as SandboxRegistry;

export type RegistryVerdict = { ok: true } | { ok: false; reason: "production_account" | "not_in_registry" | "wrong_tenant"; detail: string };

/** Whether an account may be used: listed as an approved sandbox for this tenant and never listed as production. */
export function registryVerdict(registry: SandboxRegistry, a: { provider: string; accountRef: string; scope: string }): RegistryVerdict {
  if (registry.production.some((p) => p.provider === a.provider && p.accountRef === a.accountRef)) {
    return { ok: false, reason: "production_account", detail: `${a.provider} account ${a.accountRef} is listed as production: the Lab never uses it.` };
  }
  const entry = registry.sandbox.find((s) => s.provider === a.provider && s.accountRef === a.accountRef);
  if (!entry) return { ok: false, reason: "not_in_registry", detail: `${a.provider} account ${a.accountRef} is not in the approved sandbox registry (registry v${registry.version}).` };
  if (entry.tenant !== a.scope) return { ok: false, reason: "wrong_tenant", detail: `The registry approves ${a.accountRef} for tenant ${entry.tenant}, not ${a.scope}.` };
  return { ok: true };
}

export type AccountShape = { provider: string; accountRef: string; regions: string[]; scope: string; trustRef?: string | null; name?: string };

/** Problems with an account record as it would be stored, in words; [] when it may be stored. */
export function accountProblems(a: AccountShape): string[] {
  const out: string[] = [];
  const p = a.provider as Provider;
  if (!(PROVIDERS as readonly string[]).includes(p)) return [`Unknown provider ${a.provider}.`];
  for (const v of [a.name ?? "", a.accountRef, a.scope, a.trustRef ?? "", ...a.regions]) {
    if (looksSecret(v)) {
      out.push("A value looks like a credential. Account records hold no secret: give the account id and the role ARN only.");
      break;
    }
  }
  if (!ACCOUNT_REF_RE[p].test(a.accountRef)) out.push(p === "aws" ? "An AWS account id is exactly 12 digits." : `Not a valid ${p} account reference.`);
  if (!TENANT_RE.test(a.scope)) out.push("Tenant: 2 to 40 lowercase letters, digits or hyphens.");
  const bad = a.regions.filter((r) => !REGION_RE[p].test(r));
  if (bad.length) out.push(`Not ${p} regions: ${bad.join(", ")}.`);
  if (new Set(a.regions).size !== a.regions.length) out.push("A region is listed twice.");
  if (a.trustRef) {
    if (p !== "aws") out.push(`${p} trust references are not supported (D-413).`);
    else {
      const m = AWS_ROLE_ARN_RE.exec(a.trustRef);
      if (!m) out.push("The trust reference is the IAM role ARN the broker assumes (arn:aws:iam::<account>:role/<name>).");
      else if (m[1] !== a.accountRef) out.push("The role ARN belongs to another account than the one recorded.");
    }
  }
  return out;
}

/** Problems with enabling an account (the admin who enables it is recorded as the approver). */
export function enableProblems(a: AccountShape & { status: string }, registry: SandboxRegistry = SANDBOX_REGISTRY): string[] {
  const out = accountProblems(a);
  if (a.status === "revoked") out.push("A revoked account stays revoked: register a new one after review.");
  if (PROVIDER_CAPABILITIES[a.provider as Provider]?.federation !== "supported") out.push(`Unsupported provider: only AWS can be enabled (${a.provider} is recorded for later).`);
  if (!a.trustRef) out.push("Trust missing: set the IAM role ARN whose trust policy accepts the cluster's workload identity.");
  if (!a.regions.length) out.push("List at least one allowed region.");
  const v = registryVerdict(registry, a);
  if (!v.ok) out.push(v.detail);
  return out;
}
