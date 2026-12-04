import { z } from "zod";
import { TESTABLE_INTEGRATIONS, testDirectoryIntegration } from "@/lib/integration-health";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/integrations/test `{ id }` — run one integration's live check now (Settings → Integrations, D-154).
 * Admins only; at most 20 tests in 10 minutes per admin. Only checks that already exist run (the editorial ones of
 * D-149, Cloudflare's zone check, the storage bucket listing, GitHub's repository read and the practice executor's
 * status); the result is kept and shown in the directory. No credential is ever returned or logged.
 * POST /api/admin/editorial/integrations/test keeps working for the editorial ones.
 */
export const POST = seoRoute("integration-test", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "integrations" }, async (_req, ctx) => {
  const { id } = parse(z.object({ id: z.enum(TESTABLE_INTEGRATIONS) }), ctx.body ?? {});
  const result = await testDirectoryIntegration(id, ctx.actor.id);
  await ctx.audit("integration.test", id, { ok: result.ok });
  return json(result);
});
