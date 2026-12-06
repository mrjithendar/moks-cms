import { revalidatePath } from "next/cache";
import { z } from "zod";
import { approveQuality, rerunQuality } from "@/lib/editorial/quality/approve";
import { getQualityReport } from "@/lib/editorial/quality/report";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/quality/{calendarId} — the item's quality report: gate, checks, visual audits, history (D-180). */
export const GET = seoRoute<{ id: string }>("editorial-quality", { auditPrefix: "editorial" }, async (_req, _ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  return json(await getQualityReport(id));
});

/**
 * POST /api/admin/editorial/quality/{calendarId}
 * - `{action: "approve", note?}`: a person approves an item that is ready for review (every mandatory check passed on
 *   the post as it is now). The item becomes "Validated"; the publishing policy acts on it as before. Never publishes.
 * - `{action: "rerun"}`: check the post again as it is now (after a correction the pipeline has not seen, or when the
 *   SEO agent was down and the agent checks are unverified).
 */
export const POST = seoRoute<{ id: string }>("editorial-quality-post", { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const b = parse(z.object({ action: z.enum(["approve", "rerun"]), note: z.string().max(1000).nullish() }), ctx.body ?? {});
  const actor = { id: ctx.actor.id, label: ctx.actor.label };
  if (b.action === "approve") {
    const r = await approveQuality(id, actor, { note: b.note ?? null });
    // D-181: an admin's approval here is also their approval for publication (one approval for both reviews).
    await (await import("@/lib/editorial/publication")).approvalFromQualityReview(id, ctx.actor, b.note ?? null);
    revalidatePath("/admin/calendar");
    return json({ ok: true, runId: r.runId });
  }
  const run = await rerunQuality(id, actor);
  return json({ ok: true, runId: run.id, status: run.status, readiness: run.readiness });
});
