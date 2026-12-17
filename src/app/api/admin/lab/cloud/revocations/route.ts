import { revokeExperiment } from "@/lib/lab-cloud/broker";
import { revokeExperimentInput } from "@/lib/lab-cloud/model";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/cloud/revocations `{experimentId, reason}` — refuse every new cloud session for an experiment
 * and mark its recorded sessions revoked (KAN-208, D-413). Sessions already issued expire within the hour; the D-413
 * runbook adds a deny on the role for sessions issued before the revocation. Admins only; audit-logged.
 */
export const POST = seoRoute("lab-cloud-revoke", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(revokeExperimentInput, ctx.body ?? {});
  return json({ revoked: input.experimentId, ...(await revokeExperiment(ctx.actor, input.experimentId, input.reason)) });
});
