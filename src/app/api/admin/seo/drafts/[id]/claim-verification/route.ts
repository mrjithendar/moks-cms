import { ClaimPilotError, endClaimPilot, startClaimVerification } from "@/lib/editorial/claim-pilot";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const refused = (e: unknown): never => {
  if (e instanceof ClaimPilotError) throw new SeoApiError(e.message, e.status, e.code);
  throw e;
};

/**
 * POST /api/admin/seo/drafts/{id}/claim-verification — KAN-238: opt a Calendar article's draft into the claim
 * verification pilot (or check it again) and start claim_verification_flow for it. Refused (409) while the pilot is
 * switched off. A draft in the pilot is not published until its pilot ends. Admins only, audited.
 */
export const POST = seoRoute<{ id: string }>("draft-claim-verification", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Draft not found.", 404, "not_found");
  const out = await startClaimVerification(ctx.actor, id).catch(refused);
  await ctx.audit("draft.claim_pilot.verify", id, { started: out.started, runId: out.runId, revision: out.revision });
  return json({ ok: true, ...out });
});

/**
 * DELETE /api/admin/seo/drafts/{id}/claim-verification — end the pilot for the draft: publishing works again under the
 * usual rules. Its verification results are kept. Allowed with the pilot switched off, so no draft stays held.
 */
export const DELETE = seoRoute<{ id: string }>("draft-claim-verification", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Draft not found.", 404, "not_found");
  const out = await endClaimPilot(id).catch(refused);
  await ctx.audit("draft.claim_pilot.end", id, { removed: out.removed });
  return json({ ok: true, ...out });
});
