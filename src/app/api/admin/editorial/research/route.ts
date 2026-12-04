import { getResearchSettings, saveResearchSettings } from "@/lib/editorial/research";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/research — the research gate's source minimums (D-152). */
export const GET = seoRoute("research-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getResearchSettings() }));

/** PUT /api/admin/editorial/research — save them; audit-logged with before and after. The next draft uses them. */
export const PUT = seoRoute("research-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { before, after } = await saveResearchSettings(ctx.body, ctx.actor.id);
  await ctx.audit("research.settings.update", "editorial_research", { before, after });
  return json({ settings: after });
});
