import { redact, redactString } from "@/lib/lab-cloud/redact";
import { redactCredentials } from "@/lib/lab/status";
import { canonicalJson, sha256Hex, type Envelope } from "@/lib/lab/signed-evidence";

/**
 * Sanitised outcomes of Lab recipe runs (KAN-218, D-423). Pure: no database, no network.
 *
 * The Lab's recipe runner (seo-agent app/execution/lab_recipe_runner.py) ends every run with an evidence document
 * (`moks.lab.recipe-evidence/1`: the recipe id, version and digest, the resolved inputs, each step's status and exit
 * code, the run's outcome passed / failed / error / refused / paused, and whether cleanup left the session clean). The
 * signed envelope of the same run (lab_evidence.py, D-408) adds the image, the tool versions and each command's sha256.
 * `outcomeFromRecipeEvidence` turns the two into one comparable, sanitised row: the digests that say whether two runs
 * are the same work in the same place, the outcome and a failure class. Nothing that could be a secret, a path, an
 * address or a token is kept: inputs and details go through the CMS's existing redactors and the infrastructure
 * scrubbing below (the same names verification_record.sanitize hides).
 */

export const OUTCOMES = ["passed", "failed", "error", "timeout", "environment_unavailable", "refused", "paused", "inconclusive"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Failure class categories and what they say about a run: whether trying again with the same inputs can change it. */
export const CLASS_NATURE = {
  exit: "deterministic", // a step exited with a code the recipe does not expect
  output_mismatch: "deterministic", // a step printed something other than the recipe expects
  artifact_missing: "deterministic", // a declared artifact was not produced or was over its limit
  timeout: "transient", // a step or the recipe ran out of time
  environment_unavailable: "transient", // the Lab could not run it this time
  setup_error: "transient", // the workspace or display could not be made
  step_error: "transient", // a step could not be run (isolation, a helper that did not start)
  refused: "inconclusive", // the worker cannot serve the recipe: nothing ran
  paused: "inconclusive", // an unapproved tool or permission: nothing ran
  no_observation: "inconclusive", // the run ended without a step result to judge
} as const;
export type ClassCategory = keyof typeof CLASS_NATURE;
export type Nature = (typeof CLASS_NATURE)[ClassCategory];

export const categoryOf = (failureClass: string): ClassCategory => {
  const c = failureClass.split(":")[0] as ClassCategory;
  return c in CLASS_NATURE ? c : "no_observation";
};
export const natureOf = (failureClass: string | null): Nature | "pass" => (failureClass === null ? "pass" : CLASS_NATURE[categoryOf(failureClass)]);

/** A run's outcome as stored (lab_execution_outcome). */
export type OutcomeRecord = {
  id: string;
  runId: string;
  attempt: number;
  site: string;
  recipeId: string;
  recipeVersion: number;
  recipeDigest: string;
  environment: string;
  toolchainDigest: string;
  inputDigest: string;
  commandDigest: string | null;
  outcome: Outcome;
  failureClass: string | null;
  detail: string;
  inputs: Record<string, unknown>;
  inputsRedacted: boolean;
  subject: string | null;
  evidenceId: string | null;
  session: "clean" | "quarantined";
  startedAt: string | null;
  finishedAt: string | null;
};
export type OutcomeInput = Omit<OutcomeRecord, "id">;

const DIGEST = /^sha256:[0-9a-f]{64}$/;
export const isDigest = (s: unknown): s is string => typeof s === "string" && DIGEST.test(s);
export const digestOf = (value: unknown) => `sha256:${sha256Hex(canonicalJson(value))}`;

/** The digest of a run's inputs: canonical JSON of the resolved values, before anything is redacted. */
export const inputDigestOf = (inputs: Record<string, unknown>) => digestOf(inputs ?? {});

/** The toolchain a run had: the image digest, OS, CPU and tool versions (as the signed envelope states them). */
export type Toolchain = { image: string | null; os: string | null; arch: string | null; tools: Record<string, string> };
export const toolchainDigestOf = (t: Toolchain) => digestOf({ image: t.image ?? null, os: t.os ?? null, arch: t.arch ?? null, tools: t.tools ?? {} });
export const toolchainFromEnvelope = (e: Envelope): Toolchain => ({ image: e.image_digest, os: e.os, arch: e.arch, tools: e.tools ?? {} });

/** Where a run ran: the target, the mode and the kind of environment (an emulated cloud is not the real one). */
export const environmentOf = (e: Pick<Envelope, "target" | "mode" | "kind">) => `${e.target}/${e.mode}/${e.kind}`;

/** The digest of every command a run executed: the sorted sha256 of each signed item's command. */
export const commandSetDigest = (items: { command_sha256: string }[]) => digestOf([...new Set(items.map((i) => i.command_sha256))].sort());

// Infrastructure names a stored detail never keeps (verification_record.sanitize, ported).
const SCRUB: [RegExp, string][] = [
  [/\b(LAB_CALLBACK_TOKEN|LAB_CALLBACK_URL|KUBECONFIG|LAB_RUN_ID|LAB_LLM_KEY)=\S+/g, "$1=[redacted]"],
  [/\b((?:[a-z][a-z0-9_]*)?(?:token|secret|password|passwd|pwd|api_key|apikey))\s*([=:])\s*\S+/gi, "$1$2[redacted]"],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]"],
  [/:\/\/[^/\s:@]+:[^/\s@]+@/g, "://[redacted]@"],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "<email>"],
  [/\b[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*\.svc(?:\.cluster\.local)?\b/gi, "<cluster-service>"],
  [/\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:internal|local|localdomain|lan|corp|intranet)\b/gi, "<internal-host>"],
  [/\bip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\b/gi, "<node>"],
  [/(?<![\w.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d{1,5})?(?![\w.])/g, "<address>"],
  [/\bseo-lab-[a-z0-9-]+\b/gi, "<lab-run>"],
  [/(?<![\w/])\/(?:scratch|srv\/lab-scratch|lab-scratch|var\/lab|home|root|Users)\/[^\s'"]*/g, "<path>"],
  [/(?<![\w/])\/tmp\/[^\s'"]*/g, "<path>"],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9+/_=-])/g, "[redacted]"],
];

/** Text safe to keep and show an admin: the cloud redactor (keys, JWTs), then the scrubbing above, capped. */
export function sanitizeText(text: unknown, limit = 500): string {
  let s = redactString(String(text ?? ""));
  for (const [re, by] of SCRUB) s = s.replace(re, by);
  s = s.replace(/\s+/g, " ").trim();
  return s.length > limit ? `${s.slice(0, limit - 1)}…` : s;
}

/** A URL input without user info, query or fragment (any of which can carry a token). */
function safeUrl(v: string): string {
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "[redacted]";
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return sanitizeText(v, 200);
  }
}

/** The inputs as they may be kept for a reproducer, and whether anything had to be taken out. */
export function sanitizeInputs(inputs: Record<string, unknown>): { inputs: Record<string, unknown>; redacted: boolean } {
  const keyed = redactCredentials(redact(inputs ?? {}));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(keyed).slice(0, 32)) {
    if (typeof v === "string") out[k] = /^https?:\/\//i.test(v) ? safeUrl(v) : sanitizeText(v, 200);
    else if (typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
    else out[k] = "[redacted]";
  }
  return { inputs: out, redacted: canonicalJson(out) !== canonicalJson(inputs ?? {}) };
}

/** A failure's detail normalised to a signature: digits, hex runs and ids folded so recurring failures read alike. */
export function failureSignature(detail: string): string {
  return sanitizeText(detail, 400)
    .replace(/\b[0-9a-f]{8,}\b/gi, "<hex>")
    .replace(/\d+/g, "#")
    .slice(0, 160);
}

type Rec = Record<string, unknown>;
const obj = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const slug = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 40) || "step";

/** The outcome and failure class of a runner evidence document, from its own observations. */
export function classifyRun(doc: Rec): { outcome: Outcome; failureClass: string | null; detail: string } {
  const outcome = String(doc.outcome ?? "");
  const steps = (Array.isArray(doc.steps) ? doc.steps : []).map(obj);
  const plan = obj(doc.plan);
  if (outcome === "passed") return { outcome: "passed", failureClass: null, detail: "" };
  if (outcome === "refused" || outcome === "paused") {
    const reasons = Array.isArray(plan.reasons) ? plan.reasons.map(String).join("; ") : String(doc.reason ?? "");
    return { outcome, failureClass: outcome, detail: sanitizeText(reasons) };
  }
  const bad = steps.find((s) => s.status === "failed" || s.status === "error");
  const missing = Array.isArray(doc.missingArtifacts) ? doc.missingArtifacts.map(String) : [];
  if (!bad) {
    if (outcome === "failed" && missing.length) return { outcome: "failed", failureClass: `artifact_missing:${slug(missing[0])}`, detail: sanitizeText(`missing artifacts: ${missing.join(", ")}`) };
    return { outcome: "inconclusive", failureClass: "no_observation", detail: sanitizeText(`the run ended "${outcome || "without an outcome"}" with no step result`) };
  }
  const id = slug(bad.id);
  const detail = sanitizeText(bad.detail ?? "");
  if (bad.status === "failed") {
    const code = typeof bad.exitCode === "number" ? bad.exitCode : null;
    if (/timed out|time limit|timeout/i.test(detail)) return { outcome: "timeout", failureClass: `timeout:${id}`, detail };
    if (code !== null && code !== 0) return { outcome: "failed", failureClass: `exit:${code}:${id}`, detail };
    return { outcome: "failed", failureClass: `output_mismatch:${id}`, detail };
  }
  if (/timed out|time limit|timeout/i.test(detail)) return { outcome: "timeout", failureClass: `timeout:${id}`, detail };
  if (bad.kind === "setup" || id === "setup") return { outcome: "error", failureClass: "setup_error", detail };
  if (/unavailable|did not answer|not reachable|could not run/i.test(detail)) return { outcome: "environment_unavailable", failureClass: "environment_unavailable", detail };
  return { outcome: "error", failureClass: `step_error:${id}`, detail };
}

export type RunContext = {
  site: string;
  runId: string;
  attempt?: number;
  /** The signed envelope of the same run, when there is one: environment, toolchain and commands come from it. */
  envelope?: Envelope | null;
  evidenceId?: string | null;
  /** Without an envelope the caller states them (a refused run has no envelope). */
  environment?: string;
  toolchain?: Toolchain;
  subject?: string | null;
};

/** One stored row from a runner evidence document and its run's context. Null when the document is not one. */
export function outcomeFromRecipeEvidence(doc: unknown, ctx: RunContext): OutcomeInput | null {
  const d = obj(doc);
  const recipe = obj(d.recipe);
  const env = ctx.envelope ?? null;
  const version = Number(recipe.version);
  if (d.schema !== "moks.lab.recipe-evidence/1" || typeof recipe.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(recipe.id) || !Number.isInteger(version) || version < 1 || !isDigest(recipe.digest)) return null;
  const environment = env ? environmentOf(env) : ctx.environment;
  const toolchain = env ? toolchainFromEnvelope(env) : ctx.toolchain;
  if (!environment || !toolchain || !ctx.site || !ctx.runId) return null;
  const rawInputs = obj(obj(d.plan).inputs);
  const { inputs, redacted } = sanitizeInputs(rawInputs);
  const { outcome, failureClass, detail } = classifyRun(d);
  const started = Number(d.startedAt);
  const ms = Number(d.durationMs);
  return {
    runId: String(ctx.runId).slice(0, 120),
    attempt: Math.max(1, Math.round(ctx.attempt ?? 1)),
    site: ctx.site,
    recipeId: recipe.id,
    recipeVersion: version,
    recipeDigest: String(recipe.digest),
    environment: sanitizeText(environment, 120),
    toolchainDigest: toolchainDigestOf(toolchain),
    inputDigest: inputDigestOf(rawInputs),
    commandDigest: env ? commandSetDigest(env.items) : null,
    outcome,
    failureClass,
    detail,
    inputs,
    inputsRedacted: redacted,
    subject: ctx.subject ?? env?.subject.revision_id ?? null,
    evidenceId: ctx.evidenceId ?? null,
    session: d.session === "quarantined" ? "quarantined" : "clean",
    startedAt: Number.isFinite(started) && started > 0 ? new Date(started * 1000).toISOString() : null,
    finishedAt: Number.isFinite(started) && started > 0 && Number.isFinite(ms) ? new Date(started * 1000 + ms).toISOString() : null,
  };
}
