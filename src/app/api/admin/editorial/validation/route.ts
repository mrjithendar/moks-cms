import { getValidationSettings, saveValidationSettings } from "@/lib/editorial/validation";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/validation — topic validation's switch and demand minimums (D-161). */
export const GET = seoRoute("validation-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getValidationSettings() }));

/** PUT /api/admin/editorial/validation — save them; audit-logged with before and after. The next selection run uses them. */
export const PUT = seoRoute("validation-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { before, after } = await saveValidationSettings(ctx.body, ctx.actor.id);
  await ctx.audit("validation.settings.update", "editorial_validation", { before, after });
  return json({ settings: after });
});
