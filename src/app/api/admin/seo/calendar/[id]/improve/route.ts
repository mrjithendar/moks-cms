import { z } from "zod";
import { improveCalendarDraft } from "@/lib/seo-agent/orchestrate";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/calendar/{id}/improve { comments? | instructions? } — the Editorial Crew reads the item's current
 * draft and comments, persists the comments on the calendar item brief, and regenerates an improved draft. If the item
 * has a scheduled target date, handoff automatically schedules the post once the regenerated draft is ready.
 */
export const POST = seoRoute<{ id: string }>("calendar-improve", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const b = parse(
    z.object({
      comments: z.string().trim().max(1500).optional(),
      instructions: z.string().trim().max(1500).optional(),
    }),
    ctx.body ?? {},
  );
  const comments = b.comments || b.instructions || null;
  const r = await improveCalendarDraft(id, ctx.actor, comments);
  await ctx.audit("calendar.improve", id, { ...r, instructions: comments });
  return json(r, 202);
});
