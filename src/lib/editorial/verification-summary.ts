import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { recordLabAttestationFailure } from "@/lib/metrics";
import { checkSignedEvidence, countersignKey, signedEnvironmentLabel, type EvidenceRow, type SignedFacts } from "@/lib/lab/signed-evidence";
import { agentToken } from "@/lib/seo-agent/config";
import { commandInBody, shownLines, type ReverifyResult } from "./reverify";

/**
 * "How we tested this" (Phase 10, D-349): what a reader may see of the lab's verification of a published article.
 *
 * The lab writes one verification record per marked code block (seo-agent app/execution/verification_record.py, kept
 * on the article's latest calendar draft as `document.verification_records`). The record's outcome is decided by the
 * trusted collector (the lab manager or the local demo), never by the article's text. This module turns those records
 * into the reader's section:
 *
 * - Only records whose command is still in the live article count (an edit may have removed or changed a block).
 * - The weekly re-verification (D-291) is newer evidence: a block it found broken is shown as failed, one it passed is
 *   dated by that check.
 * - A pass older than EVIDENCE_MAX_AGE_DAYS is shown as "evidence expired", never as a pass.
 * - "All examples tested" (`allPassed`) only when every runnable code example in the article has a current pass. When
 *   only some were tested, the section says how many, and there is no article-wide claim.
 * - Nothing internal reaches the page: no image digest, run id, cluster address, scratch path, token or private log.
 *   Outputs are sanitized again here and cut short; collector, checksum and cleanup details stay in the editor. A
 *   block that ran read-only against the site's own cluster (`k3s-ro`) shows no output at all: node, pod and host
 *   names have no fixed shape a pattern could catch, so the only safe output is none.
 * - A stored record is believed only after it is checked (`verifyRecord`): its collector must be a trusted one and
 *   its checksum must match its content. Anything else is shown as "Needs a person to check", never as a pass.
 * - A pass is shown only with the lab manager's attestation (`verifyAttestation`): an HMAC over what the lab ran and
 *   how it exited, keyed from SEO_AGENT_TOKEN, which the flow pods that build and post records do not hold. The
 *   record's checksum alone is unkeyed, so anyone who can store a record could compute it. The pass is dated by the
 *   attestation, not by the record.
 * - A record counts only while its whole command is still in the article, not just its first line.
 * - The page says where the examples ran only from what the lab manager attested (KAN-182, D-382): attestation v2
 *   signs the run's runtime facts (its own temporary cluster, the API token, the runtime class, whether the Job was
 *   deleted), the sha256 of the output the record stores and the article it was run for. A v2 record whose stored
 *   output was edited, or that was copied from another article, is not a pass. A v1 attestation (signed before
 *   KAN-182: command and exit code only) still counts as a pass, shown as a "partial attestation", with no claim
 *   about where it ran. A block that read the real cluster (`k3s-ro`) is always named as such.
 */

export const EVIDENCE_MAX_AGE_DAYS = 30;
export const PUBLIC_OUTPUT_MAX = 600;
/** The collectors whose records may be shown as passed (seo-agent verification_record.TRUSTED_COLLECTORS). */
export const TRUSTED_COLLECTORS: ReadonlySet<string> = new Set(["lab-manager", "local-demo"]);
/** Lab modes that read real infrastructure rather than a disposable environment (seo-agent lab_runner). */
const LIVE_MODES: ReadonlySet<string> = new Set(["k3s-ro"]);
export const LIVE_OUTPUT_WITHHELD = "Output not shown: this example read a live cluster, and its output names that cluster's machines.";
export const OUTCOMES = ["passed", "failed", "skipped", "unsupported", "environment_unavailable", "evidence_expired", "needs_human_verification"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const OUTCOME_LABEL: Record<Outcome, string> = {
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
  unsupported: "Not supported in the lab",
  environment_unavailable: "Test environment unavailable",
  evidence_expired: "Evidence expired",
  needs_human_verification: "Needs a person to check",
};

const CATEGORY_LABEL: Record<string, string> = {
  shell: "Shell",
  python: "Python",
  kubernetes: "Kubernetes",
  helm: "Helm",
  terraform: "Terraform",
  docker: "Docker",
  postgresql: "PostgreSQL",
  api: "API",
  browser: "Browser",
  configuration: "Configuration",
};

/** Code fence languages that are runnable examples (shell, scripts, SQL, infrastructure code). */
const RUNNABLE = new Set(["bash", "sh", "shell", "zsh", "console", "python", "py", "python3", "sql", "psql", "pgsql", "postgresql", "hcl", "terraform", "tf", "dockerfile", "docker"]);

/**
 * How much of a pass the lab signed: `signed` (Lab evidence v3 signed by the Lab Manager and countersigned by this
 * site, KAN-195), `full` (attestation v2: output, runtime and article too) or `partial` (v1).
 */
export type AttestationLevel = "signed" | "full" | "partial";

export type PublicExample = {
  category: string;
  command: string;
  outcome: Outcome;
  outcomeLabel: string;
  verifiedAt: string | null;
  exitStatus: number | null;
  output: string;
  /** Set for a pass: how much of it the lab signed. A partial attestation is labelled as such on the page. */
  attestation?: AttestationLevel;
};

export type PublicVerification = {
  /** The newest date at which an example passed, ISO. */
  verifiedAt: string | null;
  environments: string[];
  toolVersions: { name: string; version: string }[];
  /** Runnable code examples in the article, and how many of them have a record. */
  examples: number;
  tested: number;
  passed: number;
  counts: Partial<Record<Outcome, number>>;
  /** Every runnable example has a current pass. The only case for an article-wide claim. */
  allPassed: boolean;
  limitations: string[];
  evidence: PublicExample[];
};

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const isOutcome = (v: unknown): v is Outcome => typeof v === "string" && (OUTCOMES as readonly string[]).includes(v);

/**
 * Remove what must never reach a reader from lab output. The lab already redacts secrets (seo-agent
 * verification_record.sanitize); this is the second, independent pass at the page.
 */
export function publicText(text: string, limit = PUBLIC_OUTPUT_MAX, opts: { infra?: boolean } = {}): string {
  let t = text
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, "<redacted>")
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs]|glpat|AKIA|ASIA)[-_A-Za-z0-9]{8,}/g, "<redacted>")
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, "<redacted>")
    .replace(/\b([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)=\S+/g, "$1=<redacted>")
    .replace(/:\/\/[^/\s:@]+:[^@\s/]+@/g, "://<redacted>@")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "<redacted>")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.svc(?:\.cluster\.local)?\b/gi, "<cluster-service>")
    .replace(/\bseo-lab-[a-z0-9-]+/gi, "<lab-run>")
    .replace(/(?:\/srv\/lab-scratch|\/lab-scratch|\/scratch|\/var\/lab|\/tmp\/(?:lab|pytest|moks-lab)[^\s/]*)(?:\/[^\s'"]*)?/g, "<lab-workdir>")
    .replace(/\bsha256:[0-9a-f]{64}\b/g, "<digest>")
    .replace(/\b((?:[a-z][a-z0-9_]*)?(?:token|secret|password|passwd|pwd|api_key|apikey))\s*([=:])\s*\S+/gi, "$1$2<redacted>");
  // Infrastructure names: lab output only. An article's own command is public text the page must show as written.
  if (opts.infra !== false)
    t = t
      .replace(/\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:internal|local|localdomain|lan|corp|intranet|home\.arpa)\b/gi, "<internal-host>")
      .replace(/\bip-\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\b/gi, "<node>")
      .replace(/(?<![\w.])(?!127\.|0\.0\.0\.0)(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d{1,5})?(?![\w.])/g, "<address>")
      .replace(/(?<![\w:])(?:(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}(?::[0-9a-f]{1,4}){1,6})(?![\w:])/gi, "<address>")
      .replace(/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?-[a-z0-9]{9,10}-[a-z0-9]{5}\b/g, "<pod>");
  if (t.length > limit) t = `${t.slice(0, limit).trimEnd()}\n…`;
  return t;
}

/** Record fields the lab writes as Python floats: an integral value is serialized "2.0", not "2". */
const FLOAT_KEYS: ReadonlySet<string> = new Set(["duration_s"]);

/**
 * The record's canonical JSON as seo-agent `verification_record.checksum` hashes it: `json.dumps(sort_keys=True,
 * separators=(",", ":"), ensure_ascii=False)` without the `checksum` field.
 */
export function canonicalRecordJson(value: unknown, key = ""): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "null";
    return FLOAT_KEYS.has(key) && Number.isInteger(value) ? `${value}.0` : JSON.stringify(value);
  }
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalRecordJson(v)).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Rec)
      .filter(([k]) => !(key === "" && k === "checksum"))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalRecordJson(v, k)}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

/**
 * Whether a stored record may be believed: written by a trusted collector, with a checksum that matches its content.
 * The reason says why not, for the editor; a reader only sees "Needs a person to check".
 */
export function verifyRecord(r: Rec): { ok: true } | { ok: false; reason: string } {
  const collector = str(r.collector);
  if (!TRUSTED_COLLECTORS.has(collector)) return { ok: false, reason: "not from a trusted collector" };
  const sum = str(r.checksum);
  if (!/^[0-9a-f]{64}$/.test(sum)) return { ok: false, reason: "no checksum" };
  if (createHash("sha256").update(canonicalRecordJson(r), "utf8").digest("hex") !== sum) return { ok: false, reason: "checksum does not match" };
  return { ok: true };
}

// The key's context string stays "v1" for every attestation version: it names the key, not the body's shape.
const ATTESTATION_CONTEXT = "moks-cms/lab-attestation v1";
/** Attestation body versions the web app reads (seo-agent verification_record.ATTESTATION_VERSIONS). */
const ATTESTATION_VERSIONS: ReadonlySet<unknown> = new Set([1, 2]);
/** Runtime classes that run a container in its own kernel or user-space kernel (seo-agent SANDBOXED_RUNTIMES). */
const SANDBOXED_RUNTIMES: ReadonlySet<string> = new Set(["gvisor", "runsc", "kata", "kata-containers", "kata-qemu", "kata-fc", "sysbox", "sysbox-runc"]);
/** Why an attestation did not verify; the metric's reason label (bounded). */
export const ATTESTATION_FAILURES = [
  "no attestation key",
  "no lab attestation",
  "no signature",
  "signature does not match",
  "for another mode",
  "undated",
  "for another command",
  "the lab saw it fail",
  "output changed after the lab signed it",
  "signed for another article",
] as const;
export type AttestationFailure = (typeof ATTESTATION_FAILURES)[number];

/** Where a run ran, as the lab manager signed it (seo-agent verification_record.runtime_facts). Unknown facts are null. */
export type LabRuntime = {
  mode: string;
  imageDigest: string | null;
  arch: string | null;
  emulated: boolean;
  runtimeClass: string | null;
  /** false: the pod had no Kubernetes API token. */
  apiToken: boolean | null;
  cluster: "vcluster" | null;
  jobDeleted: boolean | null;
};

/** The key the lab manager signs runs with (seo-agent verification_record.attestation_key); null without a token. */
export function labAttestationKey(token: string | null | undefined): Buffer | null {
  return token ? createHmac("sha256", token).update(ATTESTATION_CONTEXT).digest() : null;
}

/** sha256 of a command as readers see it (seo-agent verification_record.command_digest). */
export function commandDigest(command: string): string {
  return createHash("sha256").update(shownLines(command).join("\n"), "utf8").digest("hex");
}

/** sha256 of a record's stored output (seo-agent verification_record.output_digest), what attestation v2 signs. */
export function outputDigest(output: string): string {
  return createHash("sha256").update(output, "utf8").digest("hex");
}

const runtimeOf = (raw: unknown, mode: string): LabRuntime | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Rec;
  const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
  return {
    mode,
    imageDigest: str(r.image_digest) || null,
    arch: str(r.arch) || null,
    emulated: r.emulated === true,
    runtimeClass: str(r.runtime_class) || null,
    apiToken: bool(r.api_token),
    cluster: r.cluster === "vcluster" ? "vcluster" : null,
    jobDeleted: bool(r.job_deleted),
  };
};

/**
 * A plain name for where a block ran, from attested facts only; seo-agent verification_record.environment_label words
 * it the same way. Without facts (a v1 attestation, or none) nothing is claimed about isolation.
 */
export function environmentLabel(mode: string, runtime: LabRuntime | null): string {
  if (LIVE_MODES.has(mode)) return "Read-only access to a live Kubernetes cluster";
  if (!runtime) return "Lab run (where it ran was not recorded)";
  let name = "Short-lived lab container";
  if (runtime.cluster === "vcluster") name += " with its own temporary Kubernetes cluster";
  const rc = (runtime.runtimeClass ?? "").toLowerCase();
  if (SANDBOXED_RUNTIMES.has(rc)) name += ` (${rc} sandboxed runtime)`;
  return name;
}

export type AttestationContext = {
  /** The post the record is shown on: a v2 attestation for another article does not verify here. */
  articleId?: string | null;
  /** The post's own draft ids: a v2 attestation naming a draft of another post does not verify here. */
  revisionIds?: ReadonlySet<string> | null;
};

/**
 * The runtime facts of a valid v2 attestation for this record's command, whatever the run's exit code: where a failed
 * example ran is as signed as where a passing one did. Null for v1, unsigned or mismatched attestations.
 */
export function signedRuntime(r: Rec, key: Buffer | null | undefined): LabRuntime | null {
  const a = r.lab_attestation;
  if (!key || !a || typeof a !== "object" || Array.isArray(a) || (a as Rec).v !== 2) return null;
  const att = a as Rec;
  const sig = str(att.sig);
  if (!/^[0-9a-f]{64}$/.test(sig)) return null;
  const body = Object.fromEntries(Object.entries(att).filter(([k]) => k !== "sig"));
  if (!timingSafeEqual(createHmac("sha256", key).update(canonicalRecordJson(body), "utf8").digest(), Buffer.from(sig, "hex"))) return null;
  const mode = str(r.mode) || "sandbox";
  if (str(att.mode) !== mode) return null;
  const digest = commandDigest(str(r.command));
  const items = Array.isArray(att.items) ? (att.items as unknown[]) : [];
  if (!items.some((i) => !!i && typeof i === "object" && (i as Rec).command_sha256 === digest && ((i as Rec).block == null || (i as Rec).block === r.block))) return null;
  return runtimeOf(att.runtime, mode);
}

export type AttestationCheck = { ok: true; at: string; level: AttestationLevel; runtime: LabRuntime | null } | { ok: false; reason: AttestationFailure };

/**
 * Whether the lab manager attested this record's pass: its signature verifies with `key` (constant-time compare), it is
 * for the record's mode, and one of its items is this command (and block, for a session) with exit code 0 and no
 * timeout. `at` is when the lab signed it.
 *
 * Version 2 (KAN-182) also signs the sha256 of the output the record stores, the run's runtime facts and the article
 * it ran for: the output must still be what the lab signed, and the article (when `ctx` names one) must be this one.
 * Version 1 attestations (before KAN-182) verify as `partial`: their command and exit code are signed, their output
 * and runtime are not.
 */
export function verifyAttestation(r: Rec, key: Buffer | null | undefined, ctx: AttestationContext = {}): AttestationCheck {
  const att = r.lab_attestation;
  if (!key) return { ok: false, reason: "no attestation key" };
  if (!att || typeof att !== "object" || Array.isArray(att)) return { ok: false, reason: "no lab attestation" };
  const a = att as Rec;
  const sig = str(a.sig);
  if (!/^[0-9a-f]{64}$/.test(sig)) return { ok: false, reason: "no signature" };
  const body = Object.fromEntries(Object.entries(a).filter(([k]) => k !== "sig"));
  const want = createHmac("sha256", key).update(canonicalRecordJson(body), "utf8").digest();
  if (!timingSafeEqual(want, Buffer.from(sig, "hex"))) return { ok: false, reason: "signature does not match" };
  const mode = str(r.mode) || "sandbox";
  if (!ATTESTATION_VERSIONS.has(a.v) || str(a.mode) !== mode) return { ok: false, reason: "for another mode" };
  const at = str(a.at);
  if (!at || Number.isNaN(Date.parse(at))) return { ok: false, reason: "undated" };
  const digest = commandDigest(str(r.command));
  const items = Array.isArray(a.items) ? (a.items as unknown[]) : [];
  const item = items.find((i): i is Rec => !!i && typeof i === "object" && (i as Rec).command_sha256 === digest && ((i as Rec).block == null || (i as Rec).block === r.block));
  if (!item) return { ok: false, reason: "for another command" };
  if (item.exit_code !== 0 || item.timed_out === true) return { ok: false, reason: "the lab saw it fail" };
  if (a.v === 1) return { ok: true, at, level: "partial", runtime: null };
  if (item.output_sha256 !== outputDigest(str(r.output))) return { ok: false, reason: "output changed after the lab signed it" };
  const subject = a.subject && typeof a.subject === "object" && !Array.isArray(a.subject) ? (a.subject as Rec) : {};
  const article = str(subject.article_id);
  const revision = str(subject.revision_id);
  if (article && ctx.articleId && article !== ctx.articleId) return { ok: false, reason: "signed for another article" };
  if (revision && ctx.revisionIds && !ctx.revisionIds.has(revision)) return { ok: false, reason: "signed for another article" };
  return { ok: true, at, level: "full", runtime: runtimeOf(a.runtime, mode) };
}

/** The reason an imported record carries when its pass was taken away (KAN-182). */
export const NOT_VERIFIED_BY_LAB = "Not verified by the Lab";

/**
 * Records as a Git article's lab report sends them, made safe to store (KAN-182): a "passed" record whose attestation
 * does not verify for this post and draft keeps its evidence but loses its pass. It is stored as
 * `needs_human_verification`, with `lab_verified: false`, a reason that starts "Not verified by the Lab", and a new
 * checksum. A record is never upgraded. Pure.
 */
export function importedRecords(
  records: readonly Record<string, unknown>[],
  key: Buffer | null | undefined,
  ctx: AttestationContext,
): { records: Record<string, unknown>[]; stripped: AttestationFailure[] } {
  const stripped: AttestationFailure[] = [];
  const out = records.map((r) => {
    if (r.outcome !== "passed") return r;
    const att = verifyAttestation(r, key, ctx);
    if (att.ok) return r;
    stripped.push(att.reason);
    const rest = Object.fromEntries(Object.entries(r).filter(([k]) => k !== "checksum"));
    const next: Rec = { ...rest, outcome: "needs_human_verification", lab_verified: false, reason: `${NOT_VERIFIED_BY_LAB}: ${att.reason}.` };
    return { ...next, checksum: createHash("sha256").update(canonicalRecordJson(next), "utf8").digest("hex") };
  });
  return { records: out, stripped };
}

/** The runnable code examples of an article body: fenced blocks in a runnable language, or marked for the lab. */
export function countRunnableExamples(body: string): number {
  let n = 0;
  let fence: string | null = null;
  for (const line of body.split("\n")) {
    const m = /^\s*(`{3,}|~{3,})\s*([^\s`{]*)\s*(.*)$/.exec(line);
    if (fence) {
      if (m && m[1]!.startsWith(fence) && !m[2] && !m[3]?.trim()) fence = null;
      continue;
    }
    if (!m) continue;
    fence = m[1]!;
    const lang = m[2]!.toLowerCase();
    if (RUNNABLE.has(lang) || /\bverify=/.test(m[3] ?? "")) n += 1;
  }
  return n;
}

const keyOf = (mode: string, command: string) => `${mode}\n${command.trim()}`;

/**
 * The reader's section from the article's records and its latest re-verification. Pure. Null when no record matches
 * the live text (nothing was tested, so nothing is said).
 */
export function summarizeVerification(input: {
  records: unknown;
  body: string;
  reverify?: { checkedAt: string | null; results: ReverifyResult[] } | null;
  now?: Date;
  /** labAttestationKey(SEO_AGENT_TOKEN): without it nothing shows as passed. */
  attestationKey?: Buffer | null;
  /** The post and its drafts: a v2 attestation signed for another article is not a pass here. */
  subject?: AttestationContext;
  /** Count attestation failures (the metric); off for previews and tests. */
  countFailures?: boolean;
  /** KAN-195: countersigned Lab evidence v3 rows by id (records name theirs in `lab_evidence_id`). */
  evidence?: ReadonlyMap<string, EvidenceRow>;
  /** countersignKey(): without it no record reaches the signed level. */
  countersignKey?: Buffer | null;
}): PublicVerification | null {
  const now = input.now ?? new Date();
  const body = input.body ?? "";
  const list = (Array.isArray(input.records) ? input.records : []).filter((r): r is Rec => !!r && typeof r === "object" && !Array.isArray(r));
  const checkedAt = input.reverify?.checkedAt ?? null;
  const later = new Map<string, ReverifyResult>();
  for (const r of input.reverify?.results ?? []) if (r && typeof r.command === "string") later.set(keyOf(r.mode, r.command), r);

  const seen = new Set<string>();
  const evidence: PublicExample[] = [];
  const environments = new Set<string>();
  const versions = new Map<string, string>();
  const conditions = new Set<string>();
  // Facts about the lab runs the page may state: only those every fully attested lab run shares.
  const attested: LabRuntime[] = [];
  const signed: SignedFacts[] = [];
  let unattestedLab = 0;
  let partial = 0;
  let live = 0;
  const limit = now.getTime() - EVIDENCE_MAX_AGE_DAYS * 86_400_000;
  const bodyLines = shownLines(body);
  for (const r of list) {
    const command = str(r.command);
    if (!commandInBody(bodyLines, command)) continue; // removed or changed since it was tested
    const mode = str(r.mode) || "sandbox";
    const key = keyOf(mode, command);
    if (seen.has(key)) continue;
    seen.add(key);
    const trusted = verifyRecord(r).ok;
    let outcome: Outcome = !trusted ? "needs_human_verification" : isOutcome(r.outcome) ? r.outcome : "needs_human_verification";
    let verifiedAt = str(r.verified_at) || null;
    let level: AttestationLevel | undefined;
    let runtime: LabRuntime | null = null;
    let signedFacts: SignedFacts | null = null;
    // KAN-195: countersigned v3 evidence is the strongest backing a pass can have; without it, v2/v1 decide as before.
    const v3 = outcome === "passed" && str(r.lab_evidence_id)
      ? checkSignedEvidence(r, input.evidence?.get(str(r.lab_evidence_id)), input.countersignKey ?? null, { articleId: input.subject?.articleId, revisionIds: input.subject?.revisionIds, now })
      : null;
    if (v3?.ok) {
      verifiedAt = v3.at;
      level = "signed";
      signedFacts = v3.facts;
    } else if (outcome === "passed") {
      // A stored "passed" is only a claim: the lab manager's signature makes it a pass, dated when the lab signed it.
      const att = verifyAttestation(r, input.attestationKey, input.subject);
      if (att.ok) {
        verifiedAt = att.at;
        level = att.level;
        runtime = att.runtime;
      } else {
        outcome = "needs_human_verification";
        if (input.countFailures) recordLabAttestationFailure(att.reason, "page");
      }
    }
    let exitStatus = typeof r.exit_status === "number" ? r.exit_status : null;
    let output = str(r.output);
    const again = later.get(key);
    if (again && checkedAt && (!verifiedAt || Date.parse(checkedAt) > Date.parse(verifiedAt))) {
      if (again.outcome === "broken") {
        outcome = "failed";
        verifiedAt = checkedAt;
        exitStatus = again.exitCode ?? exitStatus;
        output = again.output ?? output;
      } else if (again.outcome === "passed" && outcome === "passed") {
        verifiedAt = checkedAt;
        exitStatus = again.exitCode ?? exitStatus;
      }
    }
    if (outcome === "passed" && (!verifiedAt || !(Date.parse(verifiedAt) >= limit))) outcome = "evidence_expired";
    if (outcome !== "passed") {
      level = undefined;
      signedFacts = null;
    }
    if (!runtime && !signedFacts && trusted && outcome !== "needs_human_verification") runtime = signedRuntime(r, input.attestationKey);
    const isLive = LIVE_MODES.has(mode);
    if (isLive) live += 1;
    else if (signedFacts) signed.push(signedFacts);
    else if (runtime) attested.push(runtime);
    else unattestedLab += 1;
    if (level === "partial") partial += 1;
    const env = trusted && r.environment && typeof r.environment === "object" ? (r.environment as Rec) : {};
    // KAN-182: the name comes from what the lab signed, never from the record's own (unsigned) environment name.
    const arch = runtime?.arch ?? str(env.arch);
    if (signedFacts) environments.add(signedEnvironmentLabel(signedFacts) + (!isLive && signedFacts.arch ? ` (${publicText(signedFacts.arch, 20)})` : ""));
    else if (isLive || trusted)
      environments.add(environmentLabel(mode, runtime) + (!isLive && arch ? ` (${publicText(arch, 20)})` : ""));
    if (Array.isArray(env.conditions)) for (const c of env.conditions) if (typeof c === "string" && c.trim()) conditions.add(publicText(c, 200));
    if (trusted && r.tool_versions && typeof r.tool_versions === "object") {
      for (const [k, v] of Object.entries(r.tool_versions as Rec)) if (typeof v === "string" && v.trim()) versions.set(publicText(k, 60, { infra: false }), publicText(v, 60, { infra: false }));
    }
    evidence.push({
      category: CATEGORY_LABEL[str(r.category)] ?? "Shell",
      command: publicText(command.split("\n").filter((l) => !/^\s*#\s*lab:/.test(l)).join("\n").trim(), 2000, { infra: false }),
      outcome,
      outcomeLabel: OUTCOME_LABEL[outcome],
      verifiedAt,
      exitStatus,
      output: isLive ? LIVE_OUTPUT_WITHHELD : publicText(output),
      ...(level ? { attestation: level } : {}),
    });
  }
  if (!evidence.length) return null;

  const counts: Partial<Record<Outcome, number>> = {};
  for (const e of evidence) counts[e.outcome] = (counts[e.outcome] ?? 0) + 1;
  const passed = counts.passed ?? 0;
  const tested = evidence.length;
  const examples = Math.max(countRunnableExamples(body), tested);
  const dates = evidence.filter((e) => e.outcome === "passed" && e.verifiedAt).map((e) => e.verifiedAt!);
  const verifiedAt = dates.length ? dates.sort().at(-1)! : null;

  const limitations: string[] = [];
  if (examples > tested) limitations.push(`${examples - tested} of the ${examples} code examples were not tested.`);
  const notPassed = tested - passed;
  if (notPassed > 0) limitations.push(`${notPassed} tested example${notPassed === 1 ? " did" : "s did"} not pass, or has no current result; see each one below.`);
  for (const c of conditions) limitations.push(c.endsWith(".") ? c : `${c}.`);
  limitations.push(...whereItRan({ attested, unattestedLab, live, partial, tested, signed }));

  return {
    verifiedAt,
    environments: [...environments].sort(),
    toolVersions: [...versions.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, version]) => ({ name, version })),
    examples,
    tested,
    passed,
    counts,
    allPassed: passed === examples && passed === tested,
    limitations,
    evidence,
  };
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * What the page says about where the examples ran (KAN-182): a fact is stated only when the lab manager signed it for
 * every lab run it describes. Nothing is said about isolation for a run without attested runtime facts.
 */
export function whereItRan(x: { attested: LabRuntime[]; unattestedLab: number; live: number; partial: number; tested: number; signed?: SignedFacts[] }): string[] {
  const out: string[] = [];
  const { attested, unattestedLab, live, partial, tested } = x;
  const signed = x.signed ?? [];
  if (signed.length) {
    // KAN-195: only what the signed evidence states. An emulated service or CPU is named as such, never as the real one.
    const who = signed.length === tested ? "Examples" : `${signed.length} of the examples`;
    const facts: string[] = [];
    if (signed.every((f) => f.target === "linux-lab")) facts.push("on the dedicated Lab worker");
    if (signed.every((f) => f.apiToken === false)) facts.push("with no access to this site's Kubernetes API");
    if (signed.every((f) => f.jobDeleted === true)) facts.push("deleted after the run");
    out.push(`${who} ran in a short-lived lab environment${facts.length ? `, ${facts.join(", ")}` : ""}; the lab signed what ran and this site checked and countersigned it.`);
    const emulated = signed.filter((f) => f.kind === "emulation").length;
    if (emulated) out.push(`${emulated} example${plural(emulated, "", "s")} ran against emulated services or an emulated CPU, not the real cloud service.`);
  }
  if (attested.length) {
    const all = (f: (r: LabRuntime) => boolean) => attested.every(f);
    const facts: string[] = [];
    if (all((r) => r.cluster === "vcluster")) facts.push("each with its own temporary Kubernetes cluster");
    if (all((r) => r.apiToken === false)) facts.push("with no access to this site's Kubernetes API");
    if (all((r) => r.jobDeleted === true)) facts.push("deleted after the run");
    const who = attested.length === tested ? "Examples" : `${attested.length} of the examples`;
    out.push(`${who} ran in a short-lived lab container${facts.length ? `, ${facts.join(", ")}` : ""}, as the lab recorded and signed.`);
  }
  if (unattestedLab) {
    out.push(`For ${unattestedLab} example${plural(unattestedLab, "", "s")}, the lab did not record where ${plural(unattestedLab, "it", "they")} ran, so nothing is claimed about ${plural(unattestedLab, "its", "their")} isolation.`);
  }
  if (live) {
    out.push(
      live === tested
        ? "Examples ran read-only against a live Kubernetes cluster, not in a lab container: they changed nothing, but they did read real systems, and their output is not shown."
        : `${live} example${plural(live, "", "s")} ran read-only against a live Kubernetes cluster, not in a lab container: ${plural(live, "it", "they")} changed nothing, but ${plural(live, "it", "they")} did read real systems, and ${plural(live, "its", "their")} output is not shown.`,
    );
  }
  if (partial) {
    out.push(`${partial} pass${plural(partial, " was", "es were")} recorded before the lab signed outputs (a partial attestation): the command and its exit code are signed, the output shown is not.`);
  }
  out.push("Your environment may differ.");
  return out;
}

/** The section for a live post, or null (no records, or any error: the section is optional; the article always renders). */
export async function verificationForPost(postId: string, body: string, db?: Db): Promise<PublicVerification | null> {
  try {
    db ??= await getDb();
    const [row] = rowsOf<{ records: unknown; checked_at: string | Date | null; results: unknown; drafts: unknown }>(
      await db.execute(sql`
        select d.document -> 'verification_records' as records, r.checked_at, r.results,
          (select coalesce(json_agg(x.id::text), '[]'::json) from seo_drafts x where x.article_id = ${postId}) as drafts
        from (select document from seo_drafts where article_id = ${postId} and kind in ('new_article', 'git_import') and calendar_id is not null
              order by created_at desc limit 1) d
        left join seo_post_reverify r on r.post_id = ${postId}`),
    );
    if (!row) return null;
    const parse = (v: unknown) => (typeof v === "string" ? (JSON.parse(v) as unknown) : v);
    const results = parse(row.results);
    const drafts = parse(row.drafts);
    const records = parse(row.records);
    // KAN-195: the countersigned evidence the records name (a missing table or row just means no signed level).
    const ids = Array.isArray(records) ? records.map((x) => (x && typeof x === "object" ? str((x as Rec).lab_evidence_id) : "")).filter(Boolean) : [];
    const evidence = ids.length ? await (await import("@/lib/lab/evidence-ingest")).evidenceRows(ids, db).catch(() => new Map<string, EvidenceRow>()) : new Map<string, EvidenceRow>();
    return summarizeVerification({
      evidence,
      countersignKey: countersignKey(),
      attestationKey: labAttestationKey(agentToken()),
      subject: { articleId: postId, revisionIds: new Set(Array.isArray(drafts) ? drafts.filter((d): d is string => typeof d === "string") : []) },
      countFailures: true,
      records,
      body,
      reverify: row.checked_at ? { checkedAt: new Date(row.checked_at).toISOString(), results: Array.isArray(results) ? (results as ReverifyResult[]) : [] } : null,
    });
  } catch {
    return null;
  }
}
