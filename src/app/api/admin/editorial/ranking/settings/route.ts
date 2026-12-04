import { DEFAULT_RANKING_SETTINGS } from "@/lib/editorial/ranking-policy";
import { getRankingSettings, saveRankingSettings } from "@/lib/editorial/ranking";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/ranking/settings — the owner's weights, intents, categories and selection rules (D-151). */
export const GET = seoRoute("ranking-settings", { auditPrefix: "editorial" }, async () => json({ settings: await getRankingSettings(), defaults: DEFAULT_RANKING_SETTINGS }));

/** PUT /api/admin/editorial/ranking/settings — validate and save the whole document; audit-logged with before and after. */
export const PUT = seoRoute("ranking-settings-put", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { before, after } = await saveRankingSettings(ctx.body, ctx.actor.id);
  await ctx.audit("ranking.settings.update", "editorial_ranking", { before, after });
  return json({ settings: after });
});
