import { getStuckSettings, saveStuckSettings } from "@/lib/editorial/stuck-alerts";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/stuck-alerts — when an item counts as stuck, and whether its alert is emailed (D-192). */
export const GET = seoRoute("stuck-alerts-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getStuckSettings() }));

/** PUT /api/admin/editorial/stuck-alerts — save them; audit-logged with before and after. */
export const PUT = seoRoute("stuck-alerts-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { before, after } = await saveStuckSettings(ctx.body, ctx.actor.id);
  await ctx.audit("stuck_alerts.settings.update", "editorial_stuck_alerts", { before, after });
  return json({ settings: after });
});
