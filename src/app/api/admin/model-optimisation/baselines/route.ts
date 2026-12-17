import { z } from "zod";
import { armConfigSchema } from "@/lib/model-optimisation/compare";
import { pinInitialBaseline } from "@/lib/model-optimisation/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ family: z.string().max(80), config: armConfigSchema, reason: z.string().trim().min(5).max(500) }).strict();

/**
 * POST /api/admin/model-optimisation/baselines `{family, config, reason}` — pin a task family's first baseline (the
 * configuration in force now). Refused once a family has one: it then changes only through an approved, promoted
 * rollout or a reversal (KAN-220, D-425). Changes no configuration. Admins only; audit-logged (model_opt.baseline.pin).
 */
export const POST = seoRoute("model-optimisation-baseline", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(body, ctx.body ?? {});
  return json({ baseline: await pinInitialBaseline(ctx.actor, input) }, 201);
});
