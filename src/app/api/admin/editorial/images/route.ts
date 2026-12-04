import { getImagesSettings, saveImagesSettings } from "@/lib/editorial/images";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/images — article images and infographics per calendar draft (D-153). */
export const GET = seoRoute("images-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getImagesSettings() }));

/** PUT /api/admin/editorial/images — save them; audit-logged with before and after. Drafts written from now on use them. */
export const PUT = seoRoute("images-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { before, after } = await saveImagesSettings(ctx.body, ctx.actor.id);
  await ctx.audit("images.settings.update", "editorial_images", { before, after });
  return json({ settings: after });
});
