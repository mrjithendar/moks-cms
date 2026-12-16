import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { shownLine, type ReverifyResult } from "./reverify";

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
 *   Outputs are sanitized again here and cut short; collector, checksum and cleanup details stay in the editor.
 */

export const EVIDENCE_MAX_AGE_DAYS = 30;
export const PUBLIC_OUTPUT_MAX = 600;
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
export function publicText(text: string, limit = PUBLIC_OUTPUT_MAX): string {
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
    .replace(/\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g, "<private-address>");
  if (t.length > limit) t = `${t.slice(0, limit).trimEnd()}\n…`;
  return t;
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

const tagFree = (command: string) => shownLine(command);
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
  const limit = now.getTime() - EVIDENCE_MAX_AGE_DAYS * 86_400_000;
  for (const r of list) {
    const command = str(r.command);
    const line = tagFree(command);
    if (!line || !body.includes(line)) continue; // removed or changed since it was tested
    const mode = str(r.mode) || "sandbox";
    const key = keyOf(mode, command);
    if (seen.has(key)) continue;
    seen.add(key);
    let outcome: Outcome = isOutcome(r.outcome) ? r.outcome : "needs_human_verification";
    let verifiedAt = str(r.verified_at) || null;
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
    const env = r.environment && typeof r.environment === "object" ? (r.environment as Rec) : {};
    const name = str(env.name);
    if (name) environments.add(name + (str(env.arch) ? ` (${str(env.arch)})` : ""));
    if (Array.isArray(env.conditions)) for (const c of env.conditions) if (typeof c === "string" && c.trim()) conditions.add(publicText(c, 200));
    if (r.tool_versions && typeof r.tool_versions === "object") {
      for (const [k, v] of Object.entries(r.tool_versions as Rec)) if (typeof v === "string" && v.trim()) versions.set(publicText(k, 60), publicText(v, 60));
    }
    evidence.push({
      category: CATEGORY_LABEL[str(r.category)] ?? "Shell",
      command: publicText(command.split("\n").filter((l) => !/^\s*#\s*lab:/.test(l)).join("\n").trim(), 2000),
      outcome,
      outcomeLabel: OUTCOME_LABEL[outcome],
      verifiedAt,
      exitStatus,
      output: publicText(output),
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
  limitations.push("Examples ran in a disposable, isolated test environment, not on real or production systems. Your environment may differ.");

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
      records: parse(row.records),
      body,
      reverify: row.checked_at ? { checkedAt: new Date(row.checked_at).toISOString(), results: Array.isArray(results) ? (results as ReverifyResult[]) : [] } : null,
    });
  } catch {
    return null;
  }
}
