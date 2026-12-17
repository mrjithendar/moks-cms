import { z } from "zod";
import { loadIndexingProtection } from "@/lib/indexing/view";
import { saveProtectionSettings } from "@/lib/indexing/settings";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/seo/indexing — indexing protection (KAN-221, D-426): the switches, which providers are configured
 * (names only, never a key), quotas, the approval queue, recent receipts, observed indexing states and the latest
 * indexing audit report. PUT `{paused?, routeAutoSubmissions?}` changes the switches. Admins only; audit-logged
 * (seo.indexing.settings).
 */
export const GET = seoRoute("indexing-overview", {}, async () => json(await loadIndexingProtection()));

const settingsInput = z.object({ paused: z.boolean().optional(), routeAutoSubmissions: z.boolean().optional() }).strict();

export const PUT = seoRoute("indexing-settings", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const patch = parse(settingsInput, ctx.body ?? {});
  return json({ settings: await saveProtectionSettings(ctx.actor, patch) });
});
