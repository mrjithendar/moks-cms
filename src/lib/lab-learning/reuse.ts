import { CLOCK_SKEW_MS, countersignatureValid, envelopeSha256, parseEnvelope, type EvidenceRow } from "@/lib/lab/signed-evidence";
import { commandSetDigest, environmentOf, toolchainDigestOf, toolchainFromEnvelope, type OutcomeRecord } from "./outcomes";

/**
 * When an earlier run's signed evidence may stand in for a new run (KAN-218, D-423). Pure: no database, no network.
 *
 * Reuse needs exact compatibility, freshness and provenance, and refuses with a fixed reason otherwise:
 * - compatibility: the same site, recipe id, version and digest, environment, toolchain digest, input digest and
 *   command digest, compared exactly (no normalising, no "close enough");
 * - provenance: the earlier run passed, its evidence row is accepted and countersigned by this site (the countersign
 *   key is this site's own, so evidence from another site never verifies), its envelope is unchanged, and the
 *   envelope itself (not the unsigned outcome row) states the same recipe digest, environment, toolchain and commands;
 * - freshness: signed no longer ago than the maximum age (LAB_EVIDENCE_REUSE_MAX_AGE_HOURS), not in the future, not
 *   expired.
 * With LAB_EVIDENCE_REUSE off nothing is reused (the ticket's rollback).
 */

export const REUSE_REFUSALS = [
  "reuse is off",
  "no earlier run",
  "another site",
  "another recipe",
  "another recipe version",
  "recipe changed",
  "another environment",
  "another toolchain",
  "other inputs",
  "command changed",
  "not a pass",
  "no signed evidence",
  "evidence not accepted",
  "countersignature does not match",
  "envelope changed",
  "evidence for another recipe",
  "evidence for another environment",
  "evidence for another toolchain",
  "evidence for other commands",
  "stale",
  "signed in the future",
  "expired",
] as const;
export type ReuseRefusal = (typeof REUSE_REFUSALS)[number];

/** What the new run would be: every digest that must match. */
export type ReuseRequest = {
  site: string;
  recipeId: string;
  recipeVersion: number;
  recipeDigest: string;
  environment: string;
  toolchainDigest: string;
  inputDigest: string;
  commandDigest: string;
};

export type ReuseDecision = { reuse: true; outcomeId: string; evidenceId: string; signedAt: string } | { reuse: false; reason: ReuseRefusal; outcomeId?: string };

export function checkReuse(
  req: ReuseRequest,
  cand: { outcome: OutcomeRecord; evidence: EvidenceRow | undefined } | null,
  ctx: { enabled: boolean; key: Buffer | null; now: Date; maxAgeMs: number },
): ReuseDecision {
  if (!ctx.enabled) return { reuse: false, reason: "reuse is off" };
  if (!cand) return { reuse: false, reason: "no earlier run" };
  const o = cand.outcome;
  const no = (reason: ReuseRefusal): ReuseDecision => ({ reuse: false, reason, outcomeId: o.id });
  if (o.site !== req.site) return no("another site");
  if (o.recipeId !== req.recipeId) return no("another recipe");
  if (o.recipeVersion !== req.recipeVersion) return no("another recipe version");
  if (o.recipeDigest !== req.recipeDigest) return no("recipe changed");
  if (o.environment !== req.environment) return no("another environment");
  if (o.toolchainDigest !== req.toolchainDigest) return no("another toolchain");
  if (o.inputDigest !== req.inputDigest) return no("other inputs");
  if (o.commandDigest !== req.commandDigest) return no("command changed");
  if (o.outcome !== "passed" || o.failureClass !== null || o.session !== "clean") return no("not a pass");
  const row = cand.evidence;
  if (!o.evidenceId || !row || row.id !== o.evidenceId) return no("no signed evidence");
  if (row.status !== "accepted" || !row.countersignedAt) return no("evidence not accepted");
  const body = { id: row.id, envelope_sha256: row.envelopeSha256, article_id: row.articleId, revision_id: row.revisionId, countersigned_at: row.countersignedAt };
  if (!countersignatureValid(ctx.key, body, row.cmsSig)) return no("countersignature does not match");
  if (envelopeSha256(row.envelope) !== row.envelopeSha256) return no("envelope changed");
  const env = parseEnvelope(row.envelope);
  if (!env) return no("envelope changed");
  if (env.recipe_digest !== req.recipeDigest) return no("evidence for another recipe");
  if (environmentOf(env) !== req.environment) return no("evidence for another environment");
  if (toolchainDigestOf(toolchainFromEnvelope(env)) !== req.toolchainDigest) return no("evidence for another toolchain");
  if (commandSetDigest(env.items) !== req.commandDigest) return no("evidence for other commands");
  if (env.items.some((i) => i.exit_code !== 0 || i.timed_out)) return no("not a pass");
  const now = ctx.now.getTime();
  const signed = Date.parse(env.times.signed_at);
  if (signed > now + CLOCK_SKEW_MS) return no("signed in the future");
  if (now - signed > ctx.maxAgeMs) return no("stale");
  if (Date.parse(env.times.expires_at) <= now) return no("expired");
  return { reuse: true, outcomeId: o.id, evidenceId: row.id, signedAt: env.times.signed_at };
}
