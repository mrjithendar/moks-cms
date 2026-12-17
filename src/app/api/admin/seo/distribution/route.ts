import { z } from "zod";
import { getDb } from "@/db";
import { rollbackDistribution, saveDistributionSettings } from "@/lib/distribution/store";
import { loadDistribution } from "@/lib/distribution/view";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * Content distribution (KAN-224, D-429). Admins only; audit-logged (distribution.*).
 * GET: which channels are available (setting names only), the pause switch, deliveries and recent receipts.
 * PUT `{paused}`: pause or resume dispatch.
 * POST `{action: "rollback", reason}`: pause, cancel every unsent delivery, keep receipts and flag what was already sent
 *   for a person's follow-up. Nothing is deleted at a provider or reposted.
 */
export const GET = seoRoute("distribution-overview", {}, async () => json(await loadDistribution()));

const settingsInput = z.object({ paused: z.boolean() }).strict();
const rollbackInput = z.object({ action: z.literal("rollback"), reason: z.string().trim().min(3).max(300) }).strict();

export const PUT = seoRoute("distribution-settings", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const patch = parse(settingsInput, ctx.body ?? {});
  return json({ settings: await saveDistributionSettings(await getDb(), ctx.actor, patch) });
});

export const POST = seoRoute("distribution-rollback", { mutating: true, rate: { max: 5, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(rollbackInput, ctx.body ?? {});
  return json({ result: await rollbackDistribution(await getDb(), ctx.actor, input.reason) });
});
