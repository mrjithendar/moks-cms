import { getDb } from "@/db";
import { attentionOverview } from "@/lib/seo-intel/attention/store";
import { settingsPatch, updateAttentionSettings } from "@/lib/seo-intel/attention/settings";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/seo/attention — pages that need attention (KAN-222, D-427): the scan's settings, its last run and the
 * issues (sustained loss, volatility, overlapping search intent) with their suggestion, Calendar item and, for an
 * accepted refresh, the windows before and after it.
 * PATCH `{paused?, thresholds?, resetThresholds?}` — pause or resume new suggestions, change thresholds, or put the
 * reviewed defaults back. Decisions already taken on suggestions are never changed. Admins only; audit-logged.
 */
export const GET = seoRoute("attention", {}, async () => json(await attentionOverview(await getDb())));

export const PATCH = seoRoute("attention-settings", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const patch = parse(settingsPatch, ctx.body ?? {});
  const change = await updateAttentionSettings(await getDb(), ctx.actor.label, patch);
  const pick = (s: typeof change.before) => ({ paused: s.paused, thresholdVersion: s.thresholdVersion, thresholds: s.thresholds });
  await ctx.audit("attention.settings", "seo_attention", { before: pick(change.before), after: pick(change.after) });
  return json({ settings: change.after });
});
