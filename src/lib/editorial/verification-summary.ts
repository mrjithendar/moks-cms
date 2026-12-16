import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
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
 * - The page says where the examples ran, per mode: a disposable, isolated environment, or read-only against a live
 *   cluster. It never claims isolation for a block that read the real cluster.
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

export type PublicExample = {
  category: string;
  command: string;
  outcome: Outcome;
  outcomeLabel: string;
  verifiedAt: string | null;
  exitStatus: number | null;
  output: string;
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

const ATTESTATION_CONTEXT = "moks-cms/lab-attestation v1";

/** The key the lab manager signs runs with (seo-agent verification_record.attestation_key); null without a token. */
export function labAttestationKey(token: string | null | undefined): Buffer | null {
  return token ? createHmac("sha256", token).update(ATTESTATION_CONTEXT).digest() : null;
}

/** sha256 of a command as readers see it (seo-agent verification_record.command_digest). */
export function commandDigest(command: string): string {
  return createHash("sha256").update(shownLines(command).join("\n"), "utf8").digest("hex");
}

/**
 * Whether the lab manager attested this record's pass: its signature verifies with `key`, it is for the record's mode,
 * and one of its items is this command (and block, for a session) with exit code 0 and no timeout. `at` is when the
 * lab signed it.
 */
export function verifyAttestation(r: Rec, key: Buffer | null | undefined): { ok: true; at: string } | { ok: false; reason: string } {
  const att = r.lab_attestation;
  if (!key) return { ok: false, reason: "no attestation key" };
  if (!att || typeof att !== "object" || Array.isArray(att)) return { ok: false, reason: "no lab attestation" };
  const a = att as Rec;
  const sig = str(a.sig);
  if (!/^[0-9a-f]{64}$/.test(sig)) return { ok: false, reason: "no signature" };
  const body = Object.fromEntries(Object.entries(a).filter(([k]) => k !== "sig"));
  const want = createHmac("sha256", key).update(canonicalRecordJson(body), "utf8").digest();
  if (!timingSafeEqual(want, Buffer.from(sig, "hex"))) return { ok: false, reason: "signature does not match" };
  if (a.v !== 1 || str(a.mode) !== (str(r.mode) || "sandbox")) return { ok: false, reason: "for another mode" };
  const at = str(a.at);
  if (!at || Number.isNaN(Date.parse(at))) return { ok: false, reason: "undated" };
  const digest = commandDigest(str(r.command));
  const items = Array.isArray(a.items) ? (a.items as unknown[]) : [];
  const item = items.find((i): i is Rec => !!i && typeof i === "object" && (i as Rec).command_sha256 === digest && ((i as Rec).block == null || (i as Rec).block === r.block));
  if (!item) return { ok: false, reason: "for another command" };
  if (item.exit_code !== 0 || item.timed_out === true) return { ok: false, reason: "the lab saw it fail" };
  return { ok: true, at };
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
  const modes = new Set<string>();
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
    if (outcome === "passed") {
      // A stored "passed" is only a claim: the lab manager's signature makes it a pass, dated when the lab signed it.
      const att = verifyAttestation(r, input.attestationKey);
      if (att.ok) verifiedAt = att.at;
      else outcome = "needs_human_verification";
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
    const live = LIVE_MODES.has(mode);
    modes.add(live ? "live" : "isolated");
    const env = trusted && r.environment && typeof r.environment === "object" ? (r.environment as Rec) : {};
    const name = live ? "Read-only access to a live Kubernetes cluster" : publicText(str(env.name), 80);
    if (name) environments.add(name + (!live && str(env.arch) ? ` (${publicText(str(env.arch), 20)})` : ""));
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
      output: live ? LIVE_OUTPUT_WITHHELD : publicText(output),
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
  if (modes.has("live") && modes.has("isolated")) {
    limitations.push(
      "Some examples ran in a disposable, isolated test environment. Others ran read-only against a live Kubernetes cluster: they changed nothing, but they did read real systems, and their output is not shown. Your environment may differ.",
    );
  } else if (modes.has("live")) {
    limitations.push("Examples ran read-only against a live Kubernetes cluster, not in an isolated test environment: they changed nothing, and their output is not shown. Your environment may differ.");
  } else {
    limitations.push("Examples ran in a disposable, isolated test environment, not on real or production systems. Your environment may differ.");
  }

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

/** The section for a live post, or null (no records, or any error: the section is optional; the article always renders). */
export async function verificationForPost(postId: string, body: string, db?: Db): Promise<PublicVerification | null> {
  try {
    db ??= await getDb();
    const [row] = rowsOf<{ records: unknown; checked_at: string | Date | null; results: unknown }>(
      await db.execute(sql`
        select d.document -> 'verification_records' as records, r.checked_at, r.results
        from (select document from seo_drafts where article_id = ${postId} and kind in ('new_article', 'git_import') and calendar_id is not null
              order by created_at desc limit 1) d
        left join seo_post_reverify r on r.post_id = ${postId}`),
    );
    if (!row) return null;
    const parse = (v: unknown) => (typeof v === "string" ? (JSON.parse(v) as unknown) : v);
    const results = parse(row.results);
    return summarizeVerification({
      attestationKey: labAttestationKey(agentToken()),
      records: parse(row.records),
      body,
      reverify: row.checked_at ? { checkedAt: new Date(row.checked_at).toISOString(), results: Array.isArray(results) ? (results as ReverifyResult[]) : [] } : null,
    });
  } catch {
    return null;
  }
}
