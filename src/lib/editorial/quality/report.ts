import { getDb } from "@/db";
import { appliesTo, CHECK_BY_ID, CHECKS, claimsOf, criticalBlockers, qualityScore, ruleChecks } from "./checks";
import { gatherFacts, isCurrentHash, loadCalendar, loadPost } from "./facts";
import { qualityGate } from "./gate";
import { QualityError, currentHashes } from "./service";
import { getQualitySettings } from "./settings";
import { recentRuns, runAudits, runChecks, runClaims } from "./store";
import { CHECK_CATEGORIES, type ClaimVerdict, type EvaluatedClaim, type GateFailure, type QualityGate, type QualityRun, type StoredCheck, type VisualAuditRow } from "./types";

/** The quality report of one calendar item (Editorial → Pipeline → the item): what the reviewer reads. */

export type QualityReport = {
  item: { id: string; title: string; pipelineState: string; status: string; postId: string | null; postTitle: string | null; postPath: string | null; postStatus: string | null };
  enabled: boolean;
  gate: QualityGate;
  run: (QualityRun & { current: boolean }) | null;
  /** Every check of the latest run by category, in the catalogue's order. A check not reported yet is listed as pending. */
  categories: { category: StoredCheck["category"]; checks: (StoredCheck | { checkId: string; label: string; category: StoredCheck["category"]; mandatory: boolean; source: StoredCheck["source"]; status: "pending" })[] }[];
  audits: VisualAuditRow[];
  /**
   * Phase 11 (D-355): the critical blockers of the latest run (no score overrides them), the score beside them, and the
   * run's claims (the first page; the rest through GET …/claims).
   */
  blockers: GateFailure[];
  /**
   * Where `blockers` come from: "run" (the latest check run, about the post as it is now) or "rules" (no run is about
   * the post as it is now, so the rules were run in memory: no model, nothing written). "rules" is what approval and
   * scheduling go by in that case (gate.ts approvalBlockers, eligibility.ts), so the reviewer sees the same hold.
   */
  blockersFrom: "run" | "rules";
  /** With blockersFrom "rules": the sentences that hold the item, as the rules judge them now (first 25). Empty otherwise. */
  ruleClaims: EvaluatedClaim[];
  score: number | null;
  claims: { total: number; counts: Partial<Record<ClaimVerdict | "blocking", number>>; first: EvaluatedClaim[] };
  history: { id: string; startedAt: string; finishedAt: string | null; trigger: QualityRun["trigger"]; status: QualityRun["status"]; readiness: QualityRun["readiness"]; summary: QualityRun["summary"]; approvedBy: string | null; approvedAt: string | null; current: boolean }[];
};

export async function getQualityReport(calendarId: string): Promise<QualityReport> {
  const db = await getDb();
  const item = await loadCalendar(db, { calendarId });
  if (!item) throw new QualityError("Calendar item not found.", 404);
  const post = item.post_id ? await loadPost(db, item.post_id) : null;
  const [settings, gate, runs, hashes] = await Promise.all([getQualitySettings(db), qualityGate({ calendarId, postId: item.post_id }, db), recentRuns(db, { calendarId }, 10), item.post_id ? currentHashes(db, item.post_id) : Promise.resolve(null)]);
  const latest = runs[0] ?? null;
  const [checks, audits, claimPage] = latest ? await Promise.all([runChecks(db, latest.id), runAudits(db, latest.id), runClaims(db, latest, { limit: 25 })]) : [[], [], { claims: [], total: 0, counts: {} }];
  const by = new Map(checks.map((c) => [c.checkId, c]));
  const categories = CHECK_CATEGORIES.map((category) => ({
    category,
    checks: CHECKS.filter((d) => d.category === category && appliesTo(d, latest?.version)).map((d) => by.get(d.id) ?? { checkId: d.id, label: d.label, category: d.category, mandatory: d.mandatory, source: d.source, status: "pending" as const }),
  }));
  // A check id the catalogue no longer has (an older version) still shows, at the end of its category.
  for (const c of checks) if (!CHECK_BY_ID.has(c.checkId)) categories.find((x) => x.category === c.category)?.checks.push(c);
  // The hold approval and scheduling apply (gate.ts approvalBlockers): the run's blockers when the run is about the post
  // as it is now, else the rules run in memory. Before this, a missing or stale run showed no blockers (or old ones)
  // while scheduling was refused for "Critical quality failures".
  const runIsCurrent = !!latest && latest.status !== "cancelled" && latest.postId === item.post_id && isCurrentHash(hashes, latest.contentHash);
  let blockers: GateFailure[] = latest && runIsCurrent ? criticalBlockers(checks, latest.version) : [];
  let blockersFrom: QualityReport["blockersFrom"] = "run";
  let ruleClaims: EvaluatedClaim[] = [];
  if (!runIsCurrent && item.post_id) {
    const gathered = await gatherFacts(db, { postId: item.post_id, calendarId }, settings);
    if (gathered) {
      const evaluated = claimsOf(gathered.facts);
      blockers = criticalBlockers(ruleChecks(gathered.facts, evaluated));
      blockersFrom = "rules";
      ruleClaims = evaluated.filter((c) => c.blocking).slice(0, 25);
    }
  }
  return {
    item: { id: item.id, title: item.title, pipelineState: item.pipeline_state, status: item.status, postId: item.post_id, postTitle: post?.title ?? null, postPath: post?.path ?? null, postStatus: post?.status ?? null },
    enabled: settings.enabled,
    gate,
    run: latest ? { ...latest, current: isCurrentHash(hashes, latest.contentHash) } : null,
    categories: latest ? categories : [],
    audits,
    blockers,
    blockersFrom,
    ruleClaims,
    score: latest ? qualityScore(checks) : null,
    claims: { total: claimPage.total, counts: claimPage.counts, first: claimPage.claims },
    history: runs.map((r) => ({ id: r.id, startedAt: r.startedAt, finishedAt: r.finishedAt, trigger: r.trigger, status: r.status, readiness: r.readiness, summary: r.summary, approvedBy: r.approvedBy, approvedAt: r.approvedAt, current: isCurrentHash(hashes, r.contentHash) })),
  };
}

/** The post editor's line on quality (Phase 11, D-355): the latest check of the post, its critical blockers, score and blocking claims. */
export type QualitySummary = { calendarId: string | null; current: boolean; readiness: QualityRun["readiness"]; status: QualityRun["status"]; score: number | null; blockers: GateFailure[]; blockingClaims: number; checkedAt: string };

export async function qualitySummaryForPost(postId: string): Promise<QualitySummary | null> {
  const db = await getDb();
  const [run] = await recentRuns(db, { postId }, 1);
  if (!run) return null;
  const [checks, hashes, claims] = await Promise.all([runChecks(db, run.id), currentHashes(db, postId), runClaims(db, run, { verdict: "blocking", limit: 1 })]);
  return {
    calendarId: run.calendarId,
    current: isCurrentHash(hashes, run.contentHash),
    readiness: run.readiness,
    status: run.status,
    score: qualityScore(checks),
    blockers: criticalBlockers(checks, run.version),
    blockingClaims: claims.total,
    checkedAt: run.startedAt,
  };
}
