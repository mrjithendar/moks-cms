import { createHash } from "node:crypto";
import { z } from "zod";
import v1 from "./policy/lab-infra-v1.json";
import { redact } from "./redact";

/**
 * Infrastructure policy for Lab cloud experiments (KAN-209, D-414): a pure evaluator over Terraform's plan JSON
 * (`terraform show -json <planfile>`), against a version-controlled policy bundle (policy/lab-infra-v1.json). Anything
 * the bundle does not allow is denied: unknown providers and resource types, provisioners (local-exec, remote-exec,
 * file), other regions or accounts, more resources or capacity than allowed, public endpoints that were not approved,
 * IAM privilege changes (wildcards, escalation actions, broad managed policies, roles another service can assume),
 * missing or wrong ownership and expiry tags, names outside the experiment's prefix, and values unknown until apply
 * for anything checked. It returns every reason and a sanitised diff (sensitive values masked, credential-like text
 * redacted). It never throws on a malformed plan (that is a denial); the apply gate treats an exception as a denial.
 */

export type NumberRule = { min?: number; max?: number };
export type ResourceRule = {
  max: number;
  tagged: boolean;
  name?: string;
  namePrefix?: string;
  numbers?: Record<string, NumberRule>;
  required?: string[];
  trustedServices?: string[];
  policyArns?: string[];
  inlinePolicy?: string;
  publicEndpoint?: boolean;
};
export type PolicyBundle = {
  version: string;
  providers: string[];
  regions: string[];
  maxResources: number;
  maxTtlHours: number;
  ownerTag: { key: string; value: string };
  experimentTag: string;
  expiresTag: string;
  namePrefix: string;
  actions: string[];
  resources: Record<string, ResourceRule>;
  denyActions: string[];
  denyPolicyArns: string[];
};

/** Every bundle ever approved, by version; the active one is what new approvals and the gate use. */
export const POLICY_BUNDLES: Record<string, PolicyBundle> = { [v1.version]: v1 as PolicyBundle };
export const ACTIVE_POLICY: PolicyBundle = POLICY_BUNDLES["lab-infra/v1"]!;

/** What one approval allows; each value can only narrow the bundle. Used again by spend control (D-415). */
export const limitsSchema = z
  .object({
    maxResources: z.number().int().min(1).max(50).default(8),
    lambdaMemoryMb: z.number().int().min(128).max(10240).default(256),
    lambdaTimeoutSeconds: z.number().int().min(1).max(900).default(30),
    reservedConcurrency: z.number().int().min(0).max(100).default(1),
    maxInvocations: z.number().int().min(1).max(1_000_000).default(1000),
    maxRuntimeSeconds: z.number().int().min(60).max(86_400).default(3600),
    estimateUsd: z.number().min(0).max(1000).nullable().default(null),
  })
  .strict();
export type Limits = z.infer<typeof limitsSchema>;

export type InfraContext = {
  accountRef: string;
  region: string;
  experimentId: string;
  accountRegions: string[];
  limits: Limits;
  /** Addresses of public endpoints the approval allows (e.g. aws_lambda_function_url.demo). */
  publicRoutes: string[];
  now: Date;
  productionAccounts?: string[];
};
export type Reason = { code: string; message: string; address?: string };
export type DiffEntry = { address: string; type: string; actions: string[]; changes: { path: string; before: unknown; after: unknown }[] };
export type Evaluation = { decision: "allow" | "deny"; policyVersion: string; reasons: Reason[]; diff: DiffEntry[]; counts: Record<string, number> };

type Change = { address?: string; mode?: string; type?: string; provider_name?: string; change?: { actions?: string[]; before?: unknown; after?: unknown; after_unknown?: unknown; before_sensitive?: unknown; after_sensitive?: unknown } };
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Canonical JSON (keys sorted) so equal plans hash equally whatever the key order; `timestamp` is left out. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export function planDigest(plan: unknown): string {
  const body = isObj(plan) ? Object.fromEntries(Object.entries(plan).filter(([k]) => k !== "timestamp")) : plan;
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}
/** Digest of the Terraform source an experiment applies: every file, by path, sorted. */
export function sourceDigest(files: { path: string; content: string }[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) h.update(`${f.path}\u0000${createHash("sha256").update(f.content).digest("hex")}\n`);
  return h.digest("hex");
}

const MASK = "(sensitive)";
const UNKNOWN = "(known after apply)";
/** One level of attributes, nested values summarised; sensitive masked, unknown marked, text redacted and shortened. */
function sanitise(value: unknown, sensitive: unknown, unknown: unknown): Obj {
  const out: Obj = {};
  const v = isObj(value) ? value : {};
  const s = isObj(sensitive) ? sensitive : {};
  const u = isObj(unknown) ? unknown : {};
  for (const k of new Set([...Object.keys(v), ...Object.keys(u)])) {
    if (s[k] === true || (s[k] && typeof s[k] === "object" && JSON.stringify(s[k]).includes("true"))) out[k] = MASK;
    else if (u[k] === true) out[k] = UNKNOWN;
    else {
      const x = redact(v[k]);
      const text = typeof x === "string" ? x : JSON.stringify(x);
      out[k] = text !== undefined && text.length > 300 ? `${text.slice(0, 300)}…` : x;
    }
  }
  return out;
}

export function sanitisedDiff(plan: unknown): DiffEntry[] {
  const changes = isObj(plan) && Array.isArray(plan.resource_changes) ? (plan.resource_changes as Change[]) : [];
  return changes.slice(0, 200).map((c) => {
    const before = sanitise(c.change?.before, c.change?.before_sensitive, {});
    const after = sanitise(c.change?.after, c.change?.after_sensitive, c.change?.after_unknown);
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return {
      address: String(c.address ?? "?").slice(0, 200),
      type: String(c.type ?? "?").slice(0, 100),
      actions: (c.change?.actions ?? []).map(String),
      changes: keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => ({ path: k, before: before[k] ?? null, after: after[k] ?? null })),
    };
  });
}

/** An account id anywhere in a provider block; in resource values only inside ARNs (hashes may hold digit runs). */
const ACCOUNT_IN = /(?<![0-9])(\d{12})(?![0-9])/g;
const ACCOUNT_IN_ARN = /arn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:(\d{12}):/g;
const textOf = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v ?? ""));
const policyDoc = (v: unknown): Obj | null => {
  if (isObj(v)) return v;
  if (typeof v !== "string") return null;
  try {
    const p = JSON.parse(v) as unknown;
    return isObj(p) ? p : null;
  } catch {
    return null;
  }
};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/** Provisioners and provider blocks, in the root module and every module call. */
function walkConfiguration(conf: unknown, visit: (mod: Obj, path: string) => void, path = "root") {
  if (!isObj(conf)) return;
  visit(conf, path);
  const calls = isObj(conf.module_calls) ? conf.module_calls : {};
  for (const [name, call] of Object.entries(calls)) if (isObj(call)) walkConfiguration(call.module, visit, `${path}.${name}`);
}

export function evaluatePlan(plan: unknown, ctx: InfraContext, policy: PolicyBundle = ACTIVE_POLICY): Evaluation {
  const reasons: Reason[] = [];
  const deny = (code: string, message: string, address?: string) => reasons.push({ code, message, ...(address ? { address } : {}) });
  const counts: Record<string, number> = {};
  const done = (): Evaluation => ({ decision: reasons.length ? "deny" : "allow", policyVersion: policy.version, reasons, diff: sanitisedDiff(plan), counts });

  if (!isObj(plan) || !Array.isArray(plan.resource_changes) || typeof plan.format_version !== "string") {
    deny("malformed_plan", "Not a Terraform plan in JSON (terraform show -json): no format_version or resource_changes.");
    return done();
  }

  // Target: the account, region and anything else the plan points at.
  if (ctx.productionAccounts?.includes(ctx.accountRef)) deny("production_target", `Account ${ctx.accountRef} is a production account: the Lab never applies to it.`);
  if (!policy.regions.includes(ctx.region) || !ctx.accountRegions.includes(ctx.region)) deny("region_forbidden", `Region ${ctx.region} is not allowed (policy: ${policy.regions.join(", ")}; account: ${ctx.accountRegions.join(", ") || "none"}).`);
  const conf = plan.configuration;
  const providerConfig = isObj(conf) && isObj(conf.provider_config) ? conf.provider_config : {};
  for (const [key, p] of Object.entries(providerConfig)) {
    if (!isObj(p)) continue;
    const full = String(p.full_name ?? "");
    if (!policy.providers.includes(full)) {
      deny("provider_unsupported", `Provider ${full || key} is not allowed.`);
      continue;
    }
    const ex = isObj(p.expressions) ? p.expressions : {};
    const region = isObj(ex.region) ? ex.region.constant_value : undefined;
    if (region !== undefined && region !== ctx.region) deny("region_forbidden", `The provider ${key} targets region ${String(region)}, not the approved ${ctx.region}.`);
    if (region === undefined && isObj(ex.region)) deny("region_unknown", `The provider ${key}'s region is not a constant: it cannot be checked.`);
    for (const m of textOf(ex).matchAll(ACCOUNT_IN)) {
      if (m[1] !== ctx.accountRef) deny(ctx.productionAccounts?.includes(m[1]!) ? "production_target" : "other_account", `The provider ${key} refers to account ${m[1]}, not the approved ${ctx.accountRef}.`);
    }
    if (isObj(ex.endpoints) || isObj(ex.skip_requesting_account_id)) deny("provider_override", `The provider ${key} overrides endpoints or skips account checks.`);
  }
  walkConfiguration(isObj(conf) ? conf.root_module : null, (mod, path) => {
    for (const r of list(mod.resources)) {
      if (isObj(r) && Array.isArray(r.provisioners) && r.provisioners.length) {
        deny("provisioner_forbidden", `${String(r.address ?? path)} has provisioners (${r.provisioners.map((p) => (isObj(p) ? String(p.type) : "?")).join(", ")}): arbitrary commands are not allowed.`, String(r.address ?? ""));
      }
    }
  });

  const changes = plan.resource_changes as Change[];
  let total = 0;
  for (const c of changes) {
    const address = String(c.address ?? "?");
    const type = String(c.type ?? "");
    const actions = c.change?.actions ?? [];
    if (c.mode === "data") continue; // reads; their provider is checked above and below
    if (!policy.providers.includes(String(c.provider_name ?? ""))) deny("provider_unsupported", `${address} uses provider ${String(c.provider_name)}.`, address);
    const bad = actions.filter((a) => !policy.actions.includes(a));
    if (bad.length) deny("action_forbidden", `${address}: ${bad.join(", ")} is not allowed.`, address);
    const rule = policy.resources[type];
    if (!rule) {
      deny("resource_unknown", `${address}: resource type ${type || "?"} is not allowed by ${policy.version}.`, address);
      continue;
    }
    if (actions.every((a) => a === "delete" || a === "no-op" || a === "read")) continue; // removal is cleanup, not provisioning
    total += 1;
    counts[type] = (counts[type] ?? 0) + 1;
    const after = isObj(c.change?.after) ? c.change!.after as Obj : {};
    const unknown = isObj(c.change?.after_unknown) ? (c.change!.after_unknown as Obj) : {};
    const value = (k: string) => (unknown[k] === true ? UNKNOWN : after[k]);

    for (const m of textOf(after).matchAll(ACCOUNT_IN_ARN)) {
      if (m[1] !== ctx.accountRef) deny(ctx.productionAccounts?.includes(m[1]!) ? "production_target" : "other_account", `${address} refers to account ${m[1]}.`, address);
    }
    if (rule.name) {
      const n = value(rule.name);
      const want = (rule.namePrefix ?? policy.namePrefix).replace("{experiment}", ctx.experimentId);
      if (typeof n !== "string" || n === UNKNOWN || !n.startsWith(want)) deny("name_outside_experiment", `${address}: ${rule.name} must start with ${want}.`, address);
    }
    for (const k of rule.required ?? []) if (after[k] === undefined || after[k] === null) if (unknown[k] !== true) deny("limit_missing", `${address}: ${k} must be set.`, address);
    const narrowed: Record<string, NumberRule> = { ...rule.numbers };
    if (type === "aws_lambda_function") {
      narrowed.memory_size = { ...narrowed.memory_size, max: Math.min(narrowed.memory_size?.max ?? Infinity, ctx.limits.lambdaMemoryMb) };
      narrowed.timeout = { ...narrowed.timeout, max: Math.min(narrowed.timeout?.max ?? Infinity, ctx.limits.lambdaTimeoutSeconds) };
      narrowed.reserved_concurrent_executions = { ...narrowed.reserved_concurrent_executions, max: Math.min(narrowed.reserved_concurrent_executions?.max ?? Infinity, ctx.limits.reservedConcurrency) };
      if (after.publish === true) deny("capacity_exceeded", `${address}: publishing versions is not allowed (provisioned concurrency).`, address);
    }
    for (const [k, r] of Object.entries(narrowed)) {
      const v = value(k);
      if (v === undefined || v === null) continue;
      if (v === UNKNOWN || typeof v !== "number") deny("value_unknown", `${address}: ${k} is not known before apply; it cannot be checked.`, address);
      else if ((r.max !== undefined && v > r.max) || (r.min !== undefined && v < r.min)) deny("capacity_exceeded", `${address}: ${k} = ${v} is outside ${r.min ?? "-∞"}..${r.max ?? "∞"}.`, address);
    }
    if (rule.tagged) {
      const tags = unknown.tags === true ? null : isObj(after.tags) ? after.tags : {};
      if (!tags) deny("tags_unknown", `${address}: tags are not known before apply.`, address);
      else {
        if (tags[policy.ownerTag.key] !== policy.ownerTag.value) deny("ownership_missing", `${address}: tag ${policy.ownerTag.key}=${policy.ownerTag.value} is required.`, address);
        if (tags[policy.experimentTag] !== ctx.experimentId) deny("ownership_missing", `${address}: tag ${policy.experimentTag}=${ctx.experimentId} is required.`, address);
        const exp = Date.parse(String(tags[policy.expiresTag] ?? ""));
        if (Number.isNaN(exp)) deny("expiry_missing", `${address}: tag ${policy.expiresTag} (an ISO time) is required.`, address);
        else if (exp <= ctx.now.getTime() || exp > ctx.now.getTime() + policy.maxTtlHours * 3600_000) deny("expiry_invalid", `${address}: ${policy.expiresTag} must be in the next ${policy.maxTtlHours} hours.`, address);
      }
    }
    if (rule.trustedServices) {
      const doc = policyDoc(value("assume_role_policy"));
      if (!doc) deny("privilege_unknown", `${address}: the trust policy is not known before apply.`, address);
      else {
        for (const st of list(doc.Statement)) {
          const principal = isObj(st) ? st.Principal : undefined;
          const services = isObj(principal) ? list(principal.Service).map(String) : [];
          const others = isObj(principal) ? Object.keys(principal).filter((k) => k !== "Service") : [String(principal)];
          if (others.length || !services.length || services.some((s) => !rule.trustedServices!.includes(s))) deny("privilege_escalation", `${address}: the role may be assumed only by ${rule.trustedServices.join(", ")}.`, address);
        }
      }
    }
    if (rule.policyArns) {
      const arn = value("policy_arn");
      if (typeof arn !== "string" || arn === UNKNOWN || !rule.policyArns.includes(arn) || policy.denyPolicyArns.includes(arn)) deny("privilege_escalation", `${address}: managed policy ${String(arn)} is not allowed.`, address);
    }
    if (rule.inlinePolicy) {
      const doc = policyDoc(value(rule.inlinePolicy));
      if (!doc) deny("privilege_unknown", `${address}: the inline policy is not known before apply.`, address);
      else {
        for (const st of list(doc.Statement)) {
          if (!isObj(st)) continue;
          if (st.Effect !== "Allow") continue;
          if (st.NotAction !== undefined || st.NotResource !== undefined) deny("privilege_escalation", `${address}: NotAction / NotResource are not allowed.`, address);
          const acts = list(st.Action).map(String);
          const hit = acts.filter((a) => policy.denyActions.includes(a) || a.endsWith(":*") || a === "*");
          if (hit.length) deny("privilege_escalation", `${address}: actions ${hit.join(", ")} are not allowed.`, address);
          if (list(st.Resource).map(String).includes("*") && acts.some((a) => !a.startsWith("logs:"))) deny("privilege_escalation", `${address}: Resource "*" is allowed only for logs actions.`, address);
        }
      }
    }
    if (rule.publicEndpoint) {
      const auth = value("authorization_type");
      if (auth !== "AWS_IAM" && !ctx.publicRoutes.includes(address)) deny("public_endpoint", `${address}: a public endpoint (authorization ${String(auth)}) was not approved.`, address);
    }
  }
  for (const [type, n] of Object.entries(counts)) {
    const max = policy.resources[type]!.max;
    if (n > max) deny("capacity_exceeded", `${n} × ${type}: at most ${max}.`);
  }
  const maxTotal = Math.min(policy.maxResources, ctx.limits.maxResources);
  if (total > maxTotal) deny("capacity_exceeded", `${total} resources: at most ${maxTotal}.`);
  return done();
}
