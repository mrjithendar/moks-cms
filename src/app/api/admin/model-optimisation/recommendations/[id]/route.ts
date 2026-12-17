import { z } from "zod";
import { reviewRecommendation } from "@/lib/model-optimisation/store";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ decision: z.enum(["approve", "reject"]), reason: z.string().trim().max(1000).default("") }).strict();

/**
 * PATCH /api/admin/model-optimisation/recommendations/:id `{decision: "approve" | "reject", reason}` — a person's review
 * (KAN-220, D-425). Approval checks again that the candidate still qualifies against the same pinned version; a
 * rejection needs a reason. Neither changes configuration: an approved recommendation is rolled out separately.
 * Admins only; audit-logged (model_opt.recommendation.approve / reject).
 */
export const PATCH = seoRoute<{ id: string }>("model-optimisation-review", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) return json({ error: "No such recommendation.", code: "not_found" }, 404);
  const input = parse(body, ctx.body ?? {});
  return json({ recommendation: await reviewRecommendation(ctx.actor, id, input) });
});
