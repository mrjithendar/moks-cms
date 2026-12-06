import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { CHECK_BY_ID, QUALITY_VERSION, readinessOf, summaryOf } from "./checks";
import type { AgentSource, CheckResult, QualityRun, StoredCheck, VisualAuditRow } from "./types";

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
  const checks = await runChecks(db, runId);
  const { readiness } = readinessOf(checks);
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
