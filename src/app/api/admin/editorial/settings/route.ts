import { revalidatePath } from "next/cache";
import { DEFAULT_EDITORIAL_SETTINGS, getStoredEditorialSettings, saveEditorialSettings } from "@/lib/editorial/settings";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/settings — the publishing policy, emergency pause, limits, publishing times and preparation lead (D-148). */
export const GET = seoRoute("editorial-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getStoredEditorialSettings(), defaults: DEFAULT_EDITORIAL_SETTINGS }));

/**
 * PUT /api/admin/editorial/settings — validate and save the whole document (admins only), audit-logged with before and
 * after in the same transaction as the save (KAN-184). The editorial tick reads it on its next run (every 30 seconds); nothing already scheduled is moved by a save.
 */
export const PUT = seoRoute("editorial-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { after } = await saveEditorialSettings(ctx.body, { id: ctx.actor.id, label: ctx.actor.label });
  revalidatePath("/admin/calendar");
  return json({ settings: after });
});
