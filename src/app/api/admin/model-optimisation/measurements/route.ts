import { measurementSetSchema } from "@/lib/model-optimisation/compare";
import { recordMeasurements } from "@/lib/model-optimisation/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/model-optimisation/measurements `{family, label, source, baseline, candidate, pairs}` — record paired
 * measurements already taken (the same equivalent tasks and held-out cases for the pinned baseline and one candidate).
 * Stored once per content and never changed: the comparison evidence. Runs nothing, calls no model, spends nothing
 * (KAN-220, D-425). Admins only; audit-logged (model_opt.measurement.record).
 */
export const POST = seoRoute("model-optimisation-measurements", { mutating: true, rate: { max: 20, windowSeconds: 600 }, maxBody: 2_000_000 }, async (_req, ctx) => {
  const set = parse(measurementSetSchema, ctx.body ?? {});
  const out = await recordMeasurements(ctx.actor, set);
  return json(out, out.created ? 201 : 200);
});
