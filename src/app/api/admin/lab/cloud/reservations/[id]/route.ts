import { reviewInput, reviewReservation } from "@/lib/lab-cloud/spend";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/admin/lab/cloud/reservations/:id `{estimateUsd}` — an admin gives a reservation that had no cost
 * estimate its estimate; it is then reserved or refused against the budget like any other (KAN-210, D-415).
 */
export const PATCH = seoRoute<{ id: string }>("lab-cloud-reservation-review", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const input = parse(reviewInput, ctx.body ?? {});
  return json({ result: await reviewReservation(ctx.actor, id, input.estimateUsd) });
});
