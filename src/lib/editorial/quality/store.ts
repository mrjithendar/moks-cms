import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { CHECK_BY_ID, QUALITY_VERSION, readinessOf, summaryOf } from "./checks";
import type { AgentSource, CheckResult, ClaimDecision, ClaimVerdict, EvaluatedClaim, QualityRun, StoredCheck, VisualAuditRow } from "./types";

/** Article quality validation (D-180): the runs, their checks and the visual audits (migration 0077). */

type RunRow = {
  id: string;
  calendar_id: string | null;
  post_id: string;
  version: string;
  content_hash: string;
  post_version: number;
  trigger: QualityRun["trigger"];
  requested_by: string | null;
  status: QualityRun["status"];
  readiness: QualityRun["readiness"];
  pending: string[] | string;
  agent_runs: unknown;
  summary: unknown;
  started_at: string;
  finished_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  approval_note: string | null;
};

const arr = (v: string[] | string | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : []);
const obj = <T>(v: unknown, fallback: T): T => (v === null || v === undefined ? fallback : typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

function toRun(r: RunRow): QualityRun {
  return {
    id: String(r.id),
    calendarId: r.calendar_id ? String(r.calendar_id) : null,
    postId: String(r.post_id),
    version: r.version,
    contentHash: r.content_hash,
    postVersion: Number(r.post_version),
    trigger: r.trigger,
    requestedBy: r.requested_by,
    status: r.status,
    readiness: r.readiness,
    pending: arr(r.pending) as AgentSource[],
    agentRuns: obj<QualityRun["agentRuns"]>(r.agent_runs, {}),
    summary: obj<QualityRun["summary"]>(r.summary, {}),
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at),
    approvedBy: r.approved_by,
    approvedAt: iso(r.approved_at),
    approvalNote: r.approval_note,
  };
}

const RUN_COLUMNS = sql`id, calendar_id, post_id, version, content_hash, post_version, trigger, requested_by, status, readiness, pending, agent_runs, summary, started_at, finished_at, approved_by, approved_at, approval_note`;

export async function insertRun(db: Db, r: { calendarId: string | null; postId: string; contentHash: string; postVersion: number; trigger: QualityRun["trigger"]; requestedBy: string | null; pending: AgentSource[] }): Promise<QualityRun> {
  // A newer run replaces any run of the same post still waiting for its agents: their late results are refused.
  await db.execute(sql`update seo_quality_runs set status = 'cancelled', finished_at = now(), pending = '{}' where post_id = ${r.postId} and status = 'running'`);
  const pending = sql`array[${sql.join(
    r.pending.map((p) => sql`${p}`),
    sql`, `,
  )}]::text[]`;
  const [row] = rowsOf<RunRow>(
    await db.execute(sql`
      insert into seo_quality_runs (calendar_id, post_id, version, content_hash, post_version, trigger, requested_by, pending)
      values (${r.calendarId}, ${r.postId}, ${QUALITY_VERSION}, ${r.contentHash}, ${r.postVersion}, ${r.trigger}, ${r.requestedBy}, ${r.pending.length ? pending : sql`'{}'::text[]`})
      returning ${RUN_COLUMNS}`),
  );
  return toRun(row!);
}

export async function getRun(db: Db, id: string): Promise<QualityRun | null> {
  const [row] = rowsOf<RunRow>(await db.execute(sql`select ${RUN_COLUMNS} from seo_quality_runs where id = ${id}`));
  return row ? toRun(row) : null;
}

/** The latest run of a calendar item (or of a post, for posts not on the calendar). */
export async function latestRun(db: Db, target: { calendarId?: string | null; postId?: string | null }): Promise<QualityRun | null> {
  const [row] = target.calendarId
    ? rowsOf<RunRow>(await db.execute(sql`select ${RUN_COLUMNS} from seo_quality_runs where calendar_id = ${target.calendarId} order by started_at desc limit 1`))
    : rowsOf<RunRow>(await db.execute(sql`select ${RUN_COLUMNS} from seo_quality_runs where post_id = ${target.postId ?? null} order by started_at desc limit 1`));
  return row ? toRun(row) : null;
}

export async function recentRuns(db: Db, target: { calendarId?: string | null; postId?: string | null }, limit = 10): Promise<QualityRun[]> {
  const rows = target.calendarId
    ? rowsOf<RunRow>(await db.execute(sql`select ${RUN_COLUMNS} from seo_quality_runs where calendar_id = ${target.calendarId} order by started_at desc limit ${limit}`))
    : rowsOf<RunRow>(await db.execute(sql`select ${RUN_COLUMNS} from seo_quality_runs where post_id = ${target.postId ?? null} order by started_at desc limit ${limit}`));
  return rows.map(toRun);
}

export async function runningRuns(db: Db, limit = 50): Promise<QualityRun[]> {
  return rowsOf<RunRow>(await db.execute(sql`select ${RUN_COLUMNS} from seo_quality_runs where status = 'running' order by started_at limit ${limit}`)).map(toRun);
}

/** Store check results (a check reported twice keeps the later result). Unknown check ids are refused. */
export async function writeChecks(db: Db, runId: string, results: CheckResult[]): Promise<void> {
  for (const c of results) {
    const d = CHECK_BY_ID.get(c.checkId);
    if (!d) throw new Error(`unknown quality check ${c.checkId}`);
    await db.execute(sql`
      insert into seo_quality_checks (run_id, check_id, category, mandatory, status, explanation, evidence, source, check_version)
      values (${runId}, ${d.id}, ${d.category}, ${d.mandatory}, ${c.status}, ${c.explanation.slice(0, 2000)}, ${JSON.stringify(c.evidence ?? {})}::jsonb, ${d.source}, ${d.version})
      on conflict (run_id, check_id) do update set status = excluded.status, explanation = excluded.explanation, evidence = excluded.evidence,
        check_version = excluded.check_version, checked_at = now()`);
  }
}

export async function runChecks(db: Db, runId: string): Promise<StoredCheck[]> {
  const rows = rowsOf<{ check_id: string; category: StoredCheck["category"]; mandatory: boolean; status: StoredCheck["status"]; explanation: string; evidence: unknown; source: StoredCheck["source"]; check_version: string; checked_at: string }>(
    await db.execute(sql`select check_id, category, mandatory, status, explanation, evidence, source, check_version, checked_at from seo_quality_checks where run_id = ${runId} order by id`),
  );
  return rows.map((r) => ({
    checkId: r.check_id,
    label: CHECK_BY_ID.get(r.check_id)?.label ?? r.check_id,
    category: r.category,
    mandatory: Boolean(r.mandatory),
    status: r.status,
    explanation: r.explanation,
    evidence: obj<Record<string, unknown>>(r.evidence, {}),
    source: r.source,
    checkVersion: r.check_version,
    checkedAt: iso(r.checked_at)!,
  }));
}

export async function writeAudits(db: Db, runId: string, postId: string, rows: VisualAuditRow[]): Promise<void> {
  for (const a of rows) {
    await db.execute(sql`
      insert into seo_visual_audits (run_id, flow_run_id, post_id, media_id, image_key, src, role, verdict, score, aspects, issues, suggested_alt, model)
      values (${runId}, ${a.flowRunId}, ${postId}, ${a.mediaId}, ${a.imageKey}, ${a.src}, ${a.role}, ${a.verdict}, ${a.score}, ${JSON.stringify(a.aspects)}::jsonb,
        ${JSON.stringify(a.issues)}::jsonb, ${a.suggestedAlt}, ${a.model})
      on conflict (run_id, image_key) do update set flow_run_id = excluded.flow_run_id, media_id = excluded.media_id, src = excluded.src, role = excluded.role,
        verdict = excluded.verdict, score = excluded.score, aspects = excluded.aspects, issues = excluded.issues, suggested_alt = excluded.suggested_alt, model = excluded.model`);
  }
}

export async function runAudits(db: Db, runId: string): Promise<VisualAuditRow[]> {
  const rows = rowsOf<{ image_key: string; src: string; media_id: string | null; role: VisualAuditRow["role"]; verdict: VisualAuditRow["verdict"]; score: number | null; aspects: unknown; issues: unknown; suggested_alt: string | null; model: string | null; flow_run_id: string | null }>(
    await db.execute(sql`select image_key, src, media_id, role, verdict, score, aspects, issues, suggested_alt, model, flow_run_id from seo_visual_audits where run_id = ${runId} order by id`),
  );
  return rows.map((r) => ({
    imageKey: r.image_key,
    src: r.src,
    mediaId: r.media_id ? String(r.media_id) : null,
    role: r.role,
    verdict: r.verdict,
    score: r.score === null ? null : Number(r.score),
    aspects: obj<VisualAuditRow["aspects"]>(r.aspects, {}),
    issues: obj<string[]>(r.issues, []),
    suggestedAlt: r.suggested_alt,
    model: r.model,
    flowRunId: r.flow_run_id,
  }));
}

export async function setAgentRun(db: Db, runId: string, source: AgentSource, flowRunId: string): Promise<void> {
  await db.execute(sql`update seo_quality_runs set agent_runs = agent_runs || ${JSON.stringify({ [source]: flowRunId })}::jsonb where id = ${runId}`);
}

/**
 * A source has reported (or will never report): take it off the run's pending list. When nothing is pending any more,
 * the run completes with its readiness. Returns the run as it now is.
 */
export async function settleSource(db: Db, runId: string, source: AgentSource): Promise<QualityRun | null> {
  await db.execute(sql`update seo_quality_runs set pending = array_remove(pending, ${source}) where id = ${runId} and status = 'running'`);
  const run = await getRun(db, runId);
  if (run && run.status === "running" && run.pending.length === 0) return completeRun(db, runId);
  return run;
}

/** Finish a run: its readiness from the stored checks (a mandatory check without a result blocks). */
export async function completeRun(db: Db, runId: string): Promise<QualityRun | null> {
  const [checks, run] = await Promise.all([runChecks(db, runId), getRun(db, runId)]);
  const { readiness } = readinessOf(checks, run?.version);
  await db.execute(sql`
    update seo_quality_runs set status = 'complete', readiness = ${readiness}, summary = ${JSON.stringify(summaryOf(checks))}::jsonb, finished_at = now(), pending = '{}'
    where id = ${runId} and status = 'running'`);
  return getRun(db, runId);
}

export async function recordApproval(db: Db, runId: string, by: string, note: string | null): Promise<boolean> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`update seo_quality_runs set approved_by = ${by}, approved_at = now(), approval_note = ${note} where id = ${runId} and status = 'complete' and readiness = 'ready_for_review' and approved_at is null returning id`),
  );
  return rows.length > 0;
}

// --- Claim-to-evidence (Phase 11, D-350; migration 0101) ------------------------------------------------------------

/** Store a run's claims (a claim stored twice keeps the later verdict). */
export async function writeClaims(db: Db, runId: string, postId: string, claims: EvaluatedClaim[]): Promise<void> {
  for (const c of claims) {
    await db.execute(sql`
      insert into seo_quality_claims (run_id, post_id, claim_key, position, section, claim, kinds, material, verdict, confidence, method, reason, evidence_ref, source_url, applicable_version, evidence, blocking)
      values (${runId}, ${postId}, ${c.key}, ${c.position}, ${c.section?.slice(0, 300) ?? null}, ${c.claim.slice(0, 1000)}, ${c.kinds.length ? sql`array[${sql.join(c.kinds.map((k) => sql`${k}`), sql`, `)}]::text[]` : sql`'{}'::text[]`},
        ${c.material}, ${c.verdict}, ${c.confidence}, ${c.method}, ${c.reason.slice(0, 500)}, ${c.evidenceRef}, ${c.sourceUrl?.slice(0, 2000) ?? null}, ${c.applicableVersion?.slice(0, 200) ?? null},
        ${c.evidence ? JSON.stringify(c.evidence) : null}::jsonb, ${c.blocking})
      on conflict (run_id, claim_key) do update set position = excluded.position, section = excluded.section, verdict = excluded.verdict, confidence = excluded.confidence,
        method = excluded.method, reason = excluded.reason, evidence_ref = excluded.evidence_ref, source_url = excluded.source_url, applicable_version = excluded.applicable_version,
        evidence = excluded.evidence, blocking = excluded.blocking`);
  }
}

type ClaimRow = {
  claim_key: string; position: number; section: string | null; claim: string; kinds: string[] | string; material: boolean; verdict: ClaimVerdict; confidence: EvaluatedClaim["confidence"];
  method: string; reason: string; evidence_ref: string | null; source_url: string | null; applicable_version: string | null; evidence: unknown; blocking: boolean;
  decision: ClaimDecision | null; note: string | null; decided_by: string | null; decided_at: string | null;
};

export const CLAIM_PAGE_MAX = 100;

/**
 * One page of a run's claims in reading order, with each claim's current review (a person's decision on the same
 * sentence of the same post), and the counts by verdict. Server-side pagination: limit ≤ 100.
 */
export async function runClaims(
  db: Db,
  run: Pick<QualityRun, "id" | "postId">,
  opts: { verdict?: ClaimVerdict | "blocking" | null; limit?: number; offset?: number } = {},
): Promise<{ claims: EvaluatedClaim[]; total: number; counts: Partial<Record<ClaimVerdict | "blocking", number>> }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), CLAIM_PAGE_MAX);
  const offset = Math.max(opts.offset ?? 0, 0);
  const filter = opts.verdict === "blocking" ? sql`and c.blocking` : opts.verdict ? sql`and c.verdict = ${opts.verdict}` : sql``;
  const rows = rowsOf<ClaimRow>(
    await db.execute(sql`
      select c.claim_key, c.position, c.section, c.claim, c.kinds, c.material, c.verdict, c.confidence, c.method, c.reason, c.evidence_ref, c.source_url, c.applicable_version, c.evidence, c.blocking,
        r.decision, r.note, r.decided_by, r.decided_at
      from seo_quality_claims c left join seo_quality_claim_reviews r on r.post_id = c.post_id and r.claim_key = c.claim_key
      where c.run_id = ${run.id} ${filter} order by c.position limit ${limit} offset ${offset}`),
  );
  const tallies = rowsOf<{ verdict: string; n: number | string; blocking: number | string }>(
    await db.execute(sql`select verdict, count(*) as n, count(*) filter (where blocking) as blocking from seo_quality_claims where run_id = ${run.id} group by verdict`),
  );
  const counts: Partial<Record<ClaimVerdict | "blocking", number>> = {};
  let all = 0;
  let blocking = 0;
  for (const t of tallies) {
    counts[t.verdict as ClaimVerdict] = Number(t.n);
    all += Number(t.n);
    blocking += Number(t.blocking);
  }
  if (blocking) counts.blocking = blocking;
  const total = opts.verdict === "blocking" ? blocking : opts.verdict ? (counts[opts.verdict] ?? 0) : all;
  return {
    total,
    counts,
    claims: rows.map((r) => ({
      key: r.claim_key,
      position: Number(r.position),
      section: r.section,
      claim: r.claim,
      kinds: arr(r.kinds) as EvaluatedClaim["kinds"],
      material: Boolean(r.material),
      verdict: r.verdict,
      confidence: r.confidence,
      method: r.method,
      reason: r.reason,
      evidenceRef: r.evidence_ref,
      sourceUrl: r.source_url,
      applicableVersion: r.applicable_version,
      evidence: obj<EvaluatedClaim["evidence"]>(r.evidence, null),
      review: r.decision && r.decided_by ? { decision: r.decision, by: r.decided_by, at: iso(r.decided_at)!, note: r.note } : null,
      blocking: Boolean(r.blocking),
    })),
  };
}

/** People's decisions on the claims of a post, by claim key. */
export async function claimReviews(db: Db, postId: string): Promise<Record<string, { decision: ClaimDecision; by: string; at: string; note: string | null }>> {
  const rows = rowsOf<{ claim_key: string; decision: ClaimDecision; note: string | null; decided_by: string; decided_at: string }>(
    await db.execute(sql`select claim_key, decision, note, decided_by, decided_at from seo_quality_claim_reviews where post_id = ${postId}`),
  );
  return Object.fromEntries(rows.map((r) => [r.claim_key, { decision: r.decision, by: r.decided_by, at: iso(r.decided_at)!, note: r.note }]));
}

/** Record (or clear, with decision null) a person's decision on claims of a post. Returns how many rows changed. */
export async function setClaimReviews(db: Db, postId: string, keys: string[], decision: ClaimDecision | null, by: string, note: string | null): Promise<number> {
  let n = 0;
  for (const key of keys) {
    const rows = decision
      ? rowsOf(
          await db.execute(sql`
            insert into seo_quality_claim_reviews (post_id, claim_key, decision, note, decided_by)
            values (${postId}, ${key}, ${decision}, ${note}, ${by.slice(0, 200)})
            on conflict (post_id, claim_key) do update set decision = excluded.decision, note = excluded.note, decided_by = excluded.decided_by, decided_at = now()
            returning id`),
        )
      : rowsOf(await db.execute(sql`delete from seo_quality_claim_reviews where post_id = ${postId} and claim_key = ${key} returning id`));
    n += rows.length;
  }
  return n;
}

/** A complete run's readiness and summary again, from its stored checks (after a person's decision on a claim). */
export async function refreshReadiness(db: Db, run: Pick<QualityRun, "id" | "version">): Promise<void> {
  const checks = await runChecks(db, run.id);
  const { readiness } = readinessOf(checks, run.version);
  await db.execute(sql`update seo_quality_runs set readiness = ${readiness}, summary = ${JSON.stringify(summaryOf(checks))}::jsonb where id = ${run.id} and status = 'complete'`);
}

/** Every claim key of a run. */
export async function claimKeys(db: Db, runId: string): Promise<string[]> {
  return rowsOf<{ claim_key: string }>(await db.execute(sql`select claim_key from seo_quality_claims where run_id = ${runId}`)).map((r) => r.claim_key);
}
