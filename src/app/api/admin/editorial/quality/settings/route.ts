import { revalidatePath } from "next/cache";
import { DEFAULT_QUALITY_SETTINGS, getQualitySettings, saveQualitySettings } from "@/lib/editorial/quality/settings";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/quality/settings — the quality gate switch and your image and duplicate limits (D-180). */
export const GET = seoRoute("editorial-quality-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getQualitySettings(), defaults: DEFAULT_QUALITY_SETTINGS }));

/** PUT /api/admin/editorial/quality/settings — validate and save the whole document, audit-logged with before and after. */
export const PUT = seoRoute("editorial-quality-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { before, after } = await saveQualitySettings(ctx.body, ctx.actor.id);
  await ctx.audit("quality_settings.update", "editorial_quality", { before, after });
  revalidatePath("/admin/calendar");
  return json({ settings: after });
});
