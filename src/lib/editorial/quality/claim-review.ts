import { getDb, type Db } from "@/db";
import type { Actor } from "@/lib/posts";
import { isGitItem } from "../git-import";
import { canApprove } from "../eligibility";
import { claimsOf, evidenceChecks } from "./checks";
import { gatherFacts, isCurrentHash, loadCalendar } from "./facts";
import { QualityError } from "./service";
import { getQualitySettings } from "./settings";
import { gateRequired } from "./gate";
import { CLAIM_PAGE_MAX, claimKeys, getRun, latestRun, refreshReadiness, runClaims, setClaimReviews, writeChecks, writeClaims } from "./store";
import type { ClaimDecision, ClaimVerdict, EvaluatedClaim, QualityRun } from "./types";

/**
 * Claim-to-evidence review (Phase 11, D-355): the claims of an item's latest check run, and a person's decision on
 * them. A decision is kept by the claim's key (its normalised sentence) for the post, so it carries over to later runs
 * while the sentence stays the same; editing the sentence asks again.
 *
 * Only an admin signed in as themselves decides (the same people who approve a publication): accepting a claim is a
 * person's word that it is true; rejecting one says it is wrong and blocks approval until the sentence changes.
 * After a decision the run's claim checks are judged again in place (rules only: no model) and, when the item waits
 * on its checks (validation failed, ready for review) under the quality gate, it is checked again by the pipeline.
 */

export type ClaimPage = { runId: string | null; current: boolean; claims: EvaluatedClaim[]; total: number; counts: Partial<Record<ClaimVerdict | "blocking", number>>; limit: number; offset: number };

async function runOf(db: Db, calendarId: string, runId?: string | null): Promise<QualityRun | null> {
  if (runId) {
    const run = await getRun(db, runId);
    if (!run || run.calendarId !== calendarId) throw new QualityError("Check run not found for this item.", 404);
    return run;
  }
  return latestRun(db, { calendarId });
}

export async function listClaims(calendarId: string, opts: { runId?: string | null; verdict?: ClaimVerdict | "blocking" | null; limit?: number; offset?: number } = {}, db?: Db): Promise<ClaimPage> {
  db ??= await getDb();
  const item = await loadCalendar(db, { calendarId });
  if (!item) throw new QualityError("Calendar item not found.", 404);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), CLAIM_PAGE_MAX);
  const offset = Math.max(opts.offset ?? 0, 0);
  const run = await runOf(db, calendarId, opts.runId);
  if (!run) return { runId: null, current: false, claims: [], total: 0, counts: {}, limit, offset };
  const { currentHashes } = await import("./service");
  const [page, hashes] = await Promise.all([runClaims(db, run, { verdict: opts.verdict ?? null, limit, offset }), currentHashes(db, run.postId)]);
  return { runId: run.id, current: isCurrentHash(hashes, run.contentHash), ...page, limit, offset };
}

const RECHECK_FROM = ["validation_failed", "ready_for_review"] as const;

export async function reviewClaims(
  calendarId: string,
  actor: Actor,
  input: { claimKeys: string[]; decision: ClaimDecision | "clear"; note?: string | null },
  db?: Db,
): Promise<{ changed: number; runId: string; blocking: number; rechecking: boolean }> {
  if (!canApprove(actor)) throw new QualityError("Only an admin signed in as themselves can accept or reject a claim. The automation, flows and API keys cannot.", 403);
  db ??= await getDb();
  const item = await loadCalendar(db, { calendarId });
  if (!item?.post_id) throw new QualityError("Calendar item not found, or it has no post yet.", 404);
  const run = await latestRun(db, { calendarId });
  if (!run || run.postId !== item.post_id || run.status === "cancelled") throw new QualityError("This item has no check run to review: check it first.", 409);
  const keys = [...new Set(input.claimKeys.map((k) => k.trim()).filter(Boolean))];
  if (!keys.length) throw new QualityError("Pick at least one claim.", 400);
  // Only claims of this run: a key from elsewhere (another post, an old sentence) is refused, not stored.
  const known = new Set(await claimKeys(db, run.id));
  const unknown = keys.filter((k) => !known.has(k));
  if (unknown.length) throw new QualityError(`${unknown.length} of the claims are not in this item's latest check run: reload and try again.`, 409);
  const note = input.note?.trim().slice(0, 1000) || null;
  if (input.decision === "rejected" && !note) throw new QualityError("Say what is wrong with the claim, so the fix is clear.", 400);
  const by = actor.label;
  const postId = item.post_id;
  const changed = await db.transaction(async (tx) => setClaimReviews(tx as unknown as Db, postId, keys, input.decision === "clear" ? null : input.decision, by, note));
  // Judge the run's claims again with the decision (rules only), then store the claims, the claim checks and the
  // readiness together. Facts are read outside the transaction (they read many tables).
  const gathered = await gatherFacts(db, { postId, calendarId }, await getQualitySettings(db));
  const current = !!gathered && isCurrentHash(gathered.hashes, run.contentHash);
  let blocking = 0;
  if (gathered && current) {
    const claims = claimsOf(gathered.facts);
    blocking = claims.filter((c) => c.blocking).length;
    const ids = new Set(["claim_evidence", "software_versions"]);
    const checks = evidenceChecks(gathered.facts, claims).filter((c) => ids.has(c.checkId));
    await db.transaction(async (tx) => {
      const t = tx as unknown as Db;
      await writeClaims(t, run.id, postId, claims);
      await writeChecks(t, run.id, checks);
      await refreshReadiness(t, run);
    });
  }
  const outcome = { changed, blocking, current };
  // Under the gate, an item waiting on its checks is checked again (the pipeline reuses this run: no model runs).
  let rechecking = false;
  if (outcome.current && (await gateRequired(db, isGitItem(item.brief))) && (RECHECK_FROM as readonly string[]).includes(item.pipeline_state)) {
    const { moveTo } = await import("../pipeline");
    rechecking = await moveTo(calendarId, "images_generated", { actor: by, db, from: RECHECK_FROM, note: `Claims ${input.decision === "clear" ? "reopened" : input.decision} by ${by}: checking again.`, detail: { qualityRunId: run.id, claims: keys.length } });
  }
  const { audit } = await import("../../audit");
  await audit(actor, "seo.calendar.quality_claims", calendarId, { qualityRunId: run.id, postId: item.post_id, decision: input.decision, claims: keys.length, note });
  return { changed: outcome.changed, runId: run.id, blocking: outcome.blocking, rechecking };
}
