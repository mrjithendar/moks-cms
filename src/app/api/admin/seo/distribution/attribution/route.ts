import { z } from "zod";
import { getDb } from "@/db";
import { attributionReport, checkControlledVisits } from "@/lib/distribution/attribution";
import { DIST_CHANNELS } from "@/lib/distribution/config";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * Distribution attribution (KAN-224, D-429). Admins only.
 * GET `?postId=`: receipts, GA4 referrals by channel group and key events after the first send, with the limits.
 * POST `{visits: [{url, referrer?, consent, label?, expectChannel?, expectDeliveryId?}]}`: check controlled visits
 *   against the attribution rules. Read-only: nothing is recorded.
 */
export const GET = seoRoute("distribution-attribution", {}, async (_req, ctx) => {
  const postId = ctx.query.get("postId") ?? "";
  if (!UUID.test(postId)) return json({ error: "Give postId." }, 400);
  return json(await attributionReport(await getDb(), postId));
});

const visitsInput = z
  .object({
    visits: z
      .array(
        z
          .object({
            url: z.string().trim().min(1).max(2048),
            referrer: z.string().trim().max(2048).nullable().optional(),
            consent: z.boolean(),
            label: z.string().trim().max(80).optional(),
            expectChannel: z.enum(DIST_CHANNELS).nullable().optional(),
            expectDeliveryId: z.string().regex(UUID).nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

export const POST = seoRoute("distribution-controlled-visits", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(visitsInput, ctx.body ?? {});
  return json(await checkControlledVisits(await getDb(), input.visits));
});
