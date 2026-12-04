import { z } from "zod";
import { INTEGRATIONS, testIntegration } from "@/lib/editorial/integrations";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/editorial/integrations/test `{ id }` — run one integration's live check now (Settings → Editorial
 * calendar, D-149). Admins only; at most 20 tests in 10 minutes per admin. The result is kept and shown in the panel;
 * no credential is ever returned or logged.
 */
export const POST = seoRoute("editorial-integration-test", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { id } = parse(z.object({ id: z.enum(INTEGRATIONS) }), ctx.body ?? {});
  const result = await testIntegration(id, ctx.actor.id);
  await ctx.audit("integration.test", id, { ok: result.ok });
  return json(result);
});
