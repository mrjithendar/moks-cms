import { z } from "zod";
import { startRollout } from "@/lib/model-optimisation/store";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ recommendationId: z.string().regex(UUID) }).strict();

/**
 * POST /api/admin/model-optimisation/rollouts `{recommendationId}` — turn an approved recommendation into a versioned
 * change request through the family's configuration owner (stage prepared). Only with MODEL_OPT_TRIALS on; one open
 * rollout per family. Changes nothing yet (KAN-220, D-425). Admins only; audit-logged (model_opt.rollout.prepare).
 */
export const POST = seoRoute("model-optimisation-rollout", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const { recommendationId } = parse(body, ctx.body ?? {});
  return json({ rollout: await startRollout(ctx.actor, recommendationId) }, 201);
});
