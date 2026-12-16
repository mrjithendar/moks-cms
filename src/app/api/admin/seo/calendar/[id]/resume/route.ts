import { resumeCalendarDraft } from "@/lib/seo-agent/orchestrate";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/calendar/{id}/resume — "Resume from failed stage" (D-391, KAN-177): a failed drafting chain starts
 * again from the stage that failed, reusing the item's research checkpoint when nothing it was researched from changed.
 * Admins only (seoRoute), audited, one resume at a time.
 */
export const POST = seoRoute<{ id: string }>("calendar-resume", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const r = await resumeCalendarDraft(id, ctx.actor);
  await ctx.audit("calendar.resume", id, r);
  return json(r, 202);
});
