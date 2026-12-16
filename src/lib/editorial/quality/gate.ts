import { getDb, type Db } from "@/db";
import { isGitItem } from "../git-import";
import { blockingFailures, CHECK_BY_ID, criticalBlockers } from "./checks";
import { isCurrentHash, loadCalendar } from "./facts";
import { currentHashes } from "./service";
import { getQualitySettings } from "./settings";
import { latestRun, runChecks } from "./store";
import type { GateFailure, QualityGate, QualityRun, StoredCheck } from "./types";

/**
 * The quality gate other code reads (D-180): the pipeline, the calendar, and Phase 8's publish eligibility.
 *
 * - `passed`: the latest check run is complete, about the post as it is now (same content hash), and no mandatory
 *   check failed or went unverified.
 * - `approval`: a person approved that same run (approve.ts). Approval of older content does not carry over.
 * - `status`: "not_run" (no run yet), "running", "stale" (the post or its images changed since the run), "blocked" or
 *   "passed".
 * - `required`: the gate is switched on (Editorial → Editorial Settings → Writing → Quality Controls → Quality review), or the item came from Git
 *   (D-199: always checked).
 */

type Target = { calendarId?: string | null; postId?: string | null };

/** Whether the gate is on for an item: the switch, or an article from Git (D-199). */
export async function gateRequired(db: Db, git: boolean): Promise<boolean> {
  return git || (await getQualitySettings(db)).enabled;
}

async function resolve(db: Db, target: Target): Promise<{ calendarId: string | null; postId: string | null; git: boolean }> {
  if (!target.calendarId && !target.postId) return { calendarId: null, postId: null, git: false };
  const c = await loadCalendar(db, target.calendarId ? { calendarId: target.calendarId } : { postId: target.postId });
  // D-199: an article pushed from Git is always checked, whatever the switch says.
  return { calendarId: target.calendarId ?? null, postId: target.postId ?? c?.post_id ?? null, git: isGitItem(c?.brief) };
}

function gateOf(required: boolean, run: QualityRun | null, checks: StoredCheck[], hashes: string[] | null, inScope: (checkId: string) => boolean = () => true): QualityGate {
  const base = { required, runId: run?.id ?? null, checkedAt: run?.finishedAt ?? run?.startedAt ?? null, approval: null, critical: [] as GateFailure[] };
  if (!run || run.status === "cancelled") return { ...base, passed: false, status: "not_run", failures: [] };
  const current = isCurrentHash(hashes, run.contentHash);
  // The rules' critical blockers are known as soon as a run starts (its rules are written at once).
  const critical = current ? criticalBlockers(checks, run.version).filter((f) => inScope(f.checkId)) : [];
  if (run.status === "running") return { ...base, critical, passed: false, status: "running", failures: [] };
  const failures: GateFailure[] = blockingFailures(checks, run.version).filter((f) => inScope(f.checkId));
  if (!current) return { ...base, passed: false, status: "stale", failures };
  const approval = run.approvedAt && run.approvedBy ? { by: run.approvedBy, at: run.approvedAt, runId: run.id } : null;
  return { ...base, critical, approval, passed: failures.length === 0, status: failures.length ? "blocked" : "passed", failures };
}

/** The whole quality gate of a calendar item (or of a post not on the calendar). */
export async function qualityGate(target: Target, db?: Db): Promise<QualityGate> {
  db ??= await getDb();
  const { calendarId, postId, git } = await resolve(db, target);
  const required = await gateRequired(db, git);
  const run = await latestRun(db, calendarId ? { calendarId } : { postId });
  // An item whose run was made before it had a post (or for another post) has nothing to compare: read as not run.
  if (!run || (postId && run.postId !== postId)) return gateOf(required, null, [], null);
  const [checks, hashes] = await Promise.all([runChecks(db, run.id), currentHashes(db, run.postId)]);
  return gateOf(required, run, checks, hashes);
}

/**
 * The image part of the gate only: every images check, the Visual Auditor's included. For the image steps (Phase 6)
 * that want to know whether the images of the current version passed their audit.
 */
export async function visualAuditGate(target: Target, db?: Db): Promise<QualityGate> {
  db ??= await getDb();
  const { calendarId, postId, git } = await resolve(db, target);
  const required = await gateRequired(db, git);
  const run = await latestRun(db, calendarId ? { calendarId } : { postId });
  if (!run || (postId && run.postId !== postId)) return gateOf(required, null, [], null);
  const [checks, hashes] = await Promise.all([runChecks(db, run.id), currentHashes(db, run.postId)]);
  return gateOf(required, run, checks, hashes, (id) => CHECK_BY_ID.get(id)?.category === "images");
}

/**
 * Phase 11 (D-355): the critical blockers of the post as it is now, for a person's approval (one approval path: the
 * Calendar's Approve and the quality review's Approve both ask this). From the latest check run when it is about the
 * current version; otherwise the rules are run in memory (no model, no record written).
 */
export async function approvalBlockers(target: { calendarId: string; postId: string }, db?: Db): Promise<GateFailure[]> {
  db ??= await getDb();
  const [run, hashes] = await Promise.all([latestRun(db, { calendarId: target.calendarId }), currentHashes(db, target.postId)]);
  if (run && run.postId === target.postId && run.status !== "cancelled" && isCurrentHash(hashes, run.contentHash)) return criticalBlockers(await runChecks(db, run.id), run.version);
  const { gatherFacts } = await import("./facts");
  const { ruleChecks } = await import("./checks");
  const gathered = await gatherFacts(db, { postId: target.postId, calendarId: target.calendarId }, await getQualitySettings(db));
  return gathered ? criticalBlockers(ruleChecks(gathered.facts)) : [];
}
