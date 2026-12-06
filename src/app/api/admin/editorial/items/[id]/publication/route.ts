import { z } from "zod";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET  /api/admin/editorial/items/{id}/publication: the item's five lifecycle fields, what stands between it and
 *      publication (each requirement that fails, in words), its publication attempts and its lifecycle history (D-181).
 * POST /api/admin/editorial/items/{id}/publication: a person's action, as the signed-in admin:
 *      {action: "approve", note?}       approve the post as it is now for publication
 *      {action: "reject", reason}       send the draft back (a reason is required)
 *      {action: "validate", reason}     mark the topic validated (a reason is required)
 *      {action: "retry"}                retry a failed publication (or skip the wait after a failed attempt)
 *      {action: "cancel", reason?}      cancel a publication that has not started
 *      {action: "verify"}               check the live page again
 * A transition the lifecycle does not allow is refused with 409 and the states in words.
 */
export const GET = seoRoute<{ id: string }>("editorial-publication", {}, async (_req, _ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const { publicationView } = await import("@/lib/editorial/publication");
  const view = await publicationView(id);
  if (!view) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  return json(view);
});

const reason = z.string().trim().min(1, "Say why.").max(1000);
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(1000).nullish() }),
  z.object({ action: z.literal("reject"), reason }),
  z.object({ action: z.literal("validate"), reason }),
  z.object({ action: z.literal("retry") }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(1000).nullish() }),
  z.object({ action: z.literal("verify") }),
]);

export const POST = seoRoute<{ id: string }>("editorial-publication", { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const b = parse(body, ctx.body ?? {});
  const p = await import("@/lib/editorial/publication");
  switch (b.action) {
    case "approve":
      return json({ ok: true, lifecycle: await p.approvePublication(id, ctx.actor, { note: b.note ?? null }) });
    case "reject":
      return json({ ok: true, lifecycle: await p.rejectDraft(id, ctx.actor, b.reason) });
    case "validate":
      return json({ ok: true, lifecycle: await p.markTopicValidated(id, ctx.actor, b.reason) });
    case "retry":
      return json({ ok: true, lifecycle: await p.retryPublication(id, ctx.actor) });
    case "cancel":
      return json({ ok: true, lifecycle: await p.cancelPublication(id, ctx.actor, b.reason ?? null) });
    case "verify":
      return json({ ok: true, verification: await p.verifyAgain(id, ctx.actor) });
  }
});
