import { budgetInput, setBudget } from "@/lib/lab-cloud/spend";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * PUT /api/admin/lab/cloud/budgets `{tenant, experimentUsd, dailyUsd, monthlyUsd}` — a tenant's Lab cloud budget
 * (KAN-210, D-415). With no budget nothing can be reserved, so nothing is applied. Admins only; audit-logged.
 */
export const PUT = seoRoute("lab-cloud-budget-set", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(budgetInput, ctx.body ?? {});
  await setBudget(ctx.actor, input);
  return json({ ok: true });
});
