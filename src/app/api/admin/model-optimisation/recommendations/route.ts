import { z } from "zod";
import { proposeRecommendation } from "@/lib/model-optimisation/store";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ measurementId: z.string().regex(UUID) }).strict();

/**
 * POST /api/admin/model-optimisation/recommendations `{measurementId}` — put a qualified candidate up for a person's
 * review, with its comparison against the pinned baseline. A candidate that regresses, has too few samples or unknown
 * gates, or brings no saving has no recommendation (409 with the reasons). Changes no configuration (KAN-220, D-425).
 * Admins only; audit-logged (model_opt.recommendation.propose).
 */
export const POST = seoRoute("model-optimisation-propose", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx) => {
  const { measurementId } = parse(body, ctx.body ?? {});
  return json({ recommendation: await proposeRecommendation(ctx.actor, measurementId) }, 201);
});
