import { getDb, type Db } from "@/db";
import { isGitItem } from "../git-import";
import { blockingFailures, CHECK_BY_ID } from "./checks";
import { loadCalendar } from "./facts";
import { currentHash } from "./service";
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

async function resolve(db: Db, target: Target): Promise<{ calendarId: string | null; postId: string | null; git: boolean }> {
  if (!target.calendarId && !target.postId) return { calendarId: null, postId: null, git: false };
  const c = await loadCalendar(db, target.calendarId ? { calendarId: target.calendarId } : { postId: target.postId });
  // D-199: an article pushed from Git is always checked, whatever the switch says.
  return { calendarId: target.calendarId ?? null, postId: target.postId ?? c?.post_id ?? null, git: isGitItem(c?.brief) };
}

function gateOf(required: boolean, run: QualityRun | null, checks: StoredCheck[], hash: string | null, inScope: (checkId: string) => boolean = () => true): QualityGate {
  const base = { required, runId: run?.id ?? null, checkedAt: run?.finishedAt ?? run?.startedAt ?? null, approval: null };
  if (!run || run.status === "cancelled") return { ...base, passed: false, status: "not_run", failures: [] };
  if (run.status === "running") return { ...base, passed: false, status: "running", failures: [] };
  const failures: GateFailure[] = blockingFailures(checks).filter((f) => inScope(f.checkId));
  if (!hash || hash !== run.contentHash) return { ...base, passed: false, status: "stale", failures };
  const approval = run.approvedAt && run.approvedBy ? { by: run.approvedBy, at: run.approvedAt, runId: run.id } : null;
  return { ...base, approval, passed: failures.length === 0, status: failures.length ? "blocked" : "passed", failures };
}

/** The whole quality gate of a calendar item (or of a post not on the calendar). */
export async function qualityGate(target: Target, db?: Db): Promise<QualityGate> {
  db ??= await getDb();
  const settings = await getQualitySettings(db);
  const { calendarId, postId, git } = await resolve(db, target);
  const required = settings.enabled || git;
  const run = await latestRun(db, calendarId ? { calendarId } : { postId });
  // An item whose run was made before it had a post (or for another post) has nothing to compare: read as not run.
  if (!run || (postId && run.postId !== postId)) return gateOf(required, null, [], null);
  const [checks, hash] = await Promise.all([runChecks(db, run.id), currentHash(db, run.postId)]);
  return gateOf(required, run, checks, hash);
}

/**
 * The image part of the gate only: every images check, the Visual Auditor's included. For the image steps (Phase 6)
 * that want to know whether the images of the current version passed their audit.
 */
export async function visualAuditGate(target: Target, db?: Db): Promise<QualityGate> {
  db ??= await getDb();
  const settings = await getQualitySettings(db);
  const { calendarId, postId, git } = await resolve(db, target);
  const required = settings.enabled || git;
  const run = await latestRun(db, calendarId ? { calendarId } : { postId });
  if (!run || (postId && run.postId !== postId)) return gateOf(required, null, [], null);
  const [checks, hash] = await Promise.all([runChecks(db, run.id), currentHash(db, run.postId)]);
  return gateOf(required, run, checks, hash, (id) => CHECK_BY_ID.get(id)?.category === "images");
}
