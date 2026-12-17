import { z } from "zod";
import { recordForecast } from "@/lib/lab-cost/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ config: z.string().regex(/^[a-z0-9][a-z0-9@._:/-]{1,119}$/).optional() }).strict();

/**
 * POST /api/admin/lab/costs/experiments/:id/forecast `{config?}` — keep the forecast shown now (or the approved static
 * estimate with forecasting off) as this experiment's recorded forecast, apart from accrued and settled amounts, so it
 * can later be set against the charges. An unknown forecast is stored without a number. Approves, reserves and spends
 * nothing (KAN-219, D-424). Admins only; audit-logged (lab.cost.forecast.record).
 */
export const POST = seoRoute<{ id: string }>("lab-costs-forecast", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const { config } = parse(body, ctx.body ?? {});
  return json(await recordForecast(ctx.actor, id, { configKey: config }), 201);
});
