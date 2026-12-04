import { getDiscoverySettings, saveDiscoverySettings } from "@/lib/editorial/discovery";
import { DEFAULT_DISCOVERY_SETTINGS } from "@/lib/editorial/discovery-policy";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/discovery/settings — topic discovery's sources and filters (D-150). */
export const GET = seoRoute("discovery-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getDiscoverySettings(), defaults: DEFAULT_DISCOVERY_SETTINGS }));

/** PUT /api/admin/editorial/discovery/settings — validate and save the whole document; audit-logged with before and after. */
export const PUT = seoRoute("discovery-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { before, after } = await saveDiscoverySettings(ctx.body, ctx.actor.id);
  await ctx.audit("discovery.settings.update", "editorial_discovery", { before, after });
  return json({ settings: after });
});
