import { z } from "zod";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET  /api/admin/editorial/items/{id}/publication: the item's five lifecycle fields, what stands between it and
 *      publication (each requirement that fails, in words), its publication attempts and its lifecycle history (D-181),
 *      and (D-354) its governance status and newest append-only governance records.
 *      ?audit=1&before=<ISO time>&limit=<1-200>: only the governance records, newest first, older than `before`.
 * POST /api/admin/editorial/items/{id}/publication: a person's action, as the signed-in admin:
 *      {action: "approve", note?}       approve the post as it is now for publication
 *      {action: "reject", reason}       send the draft back (a reason is required)
 *      {action: "validate", reason}     mark the topic validated (a reason is required)
 *      {action: "retry"}                retry a failed publication (or skip the wait after a failed attempt)
 *      {action: "cancel", reason?}      cancel a publication that has not started
 *      {action: "verify"}               check the live page again
 *      {action: "publish"}              publish now (D-192: queued when it only waits for images or checks, and,
 *                                       D-354, bound to the text as it is now; the answer says {queued: {message}})
 *      {action: "withdraw"}             withdraw a pending publish request
 *      {action: "rollback", version, expectedVersion, reason}
 *                                       roll the published post back to an earlier version it published (D-354):
 *                                       `expectedVersion` is the version the person saw; the live check runs again
 * A transition the lifecycle does not allow is refused with 409 and the states in words.
 */
export const GET = seoRoute<{ id: string }>("editorial-publication", {}, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  if (ctx.query.get("audit") === "1") {
    const before = ctx.query.get("before");
    if (before && !Number.isFinite(Date.parse(before))) throw new SeoApiError("before must be a date and time.", 400, "invalid");
    const limit = Number(ctx.query.get("limit") ?? 50);
    const { publicationAuditOf } = await import("@/lib/editorial/governance");
    const audit = await publicationAuditOf(id, { limit: Number.isFinite(limit) ? limit : 50, before: before ? new Date(before).toISOString() : null });
    return json({ audit, next: audit.length ? audit[audit.length - 1]!.at : null });
  }
  const { publicationView } = await import("@/lib/editorial/publication");
  const view = await publicationView(id, ctx.actor);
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
  z.object({ action: z.literal("publish") }),
  z.object({ action: z.literal("withdraw") }),
  z.object({ action: z.literal("rollback"), version: z.number().int().positive(), expectedVersion: z.number().int().positive(), reason }),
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
    case "publish": {
      const r = await p.publishNow(id, ctx.actor);
      return json({ ok: true, lifecycle: r.lifecycle, queued: r.queued }, r.queued ? 202 : 200);
    }
    case "withdraw":
      return json({ ok: true, lifecycle: await p.withdrawPublishRequest(id, ctx.actor) });
    case "rollback": {
      const r = await p.rollbackToVersion(id, ctx.actor, { version: b.version, expectedVersion: b.expectedVersion, reason: b.reason });
      return json({ ok: true, ...r });
    }
  }
});
