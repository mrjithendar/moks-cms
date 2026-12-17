import { getDb } from "@/db";
import { runAttentionScan } from "@/lib/seo-intel/attention/store";
import { json, seoRoute } from "@/lib/seo-intel/http";
import { getSeoSettings } from "@/lib/seo-intel/settings";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/attention/scan — run the attention scan now (KAN-222, D-427). It reads stored Search Console,
 * Google Analytics and DataForSEO rows (calls no provider) and, unless paused, makes or refreshes one pending
 * suggestion per issue; a suggestion someone already reviewed is left as it is. Nothing is rewritten or published.
 * Admins only; audit-logged.
 */
export const POST = seoRoute("attention-scan", { mutating: true, rate: { max: 6, windowSeconds: 600 } }, async (_req, ctx) => {
  const r = await runAttentionScan(await getDb(), await getSeoSettings(), { trigger: "manual", actor: ctx.actor.label });
  const body = { scanId: r.scanId, paused: r.paused, created: r.created, refreshed: r.refreshed, reviewed: r.reviewed, issues: r.issues, resolved: r.resolved, verdicts: r.verdicts, note: r.outcome.result.note };
  await ctx.audit("attention.scan", r.scanId, body);
  const msg = r.paused
    ? `Scanned: ${r.issues} issue(s). New suggestions are paused, so none was made.`
    : `Scanned: ${r.issues} issue(s); ${r.created} new suggestion(s), ${r.refreshed} refreshed, ${r.reviewed} already decided and left as they are.`;
  return json({ ...body, message: msg });
});
