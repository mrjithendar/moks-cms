import { z } from "zod";
import { sectionsOfItem, SECTIONS_MAX } from "@/lib/editorial/sections";
import { startSectionRewrite } from "@/lib/seo-agent/orchestrate";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** GET /api/admin/seo/calendar/{id}/sections — the H2 sections of the item's draft that can be rewritten (D-346). */
export const GET = seoRoute<{ id: string }>("calendar-sections-list", {}, async (_req, _ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  return json(await sectionsOfItem(id));
});

/**
 * POST /api/admin/seo/calendar/{id}/sections { headings, instructions? } — draft_topic_flow rewrites only these
 * sections of the item's draft and they are spliced into the post as it is when the run saves; the rest of the post,
 * including the person's edits, stays as it is (D-346, lib/editorial/sections.ts).
 */
export const POST = seoRoute<{ id: string }>("calendar-sections", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const b = parse(
    z.object({
      headings: z.array(z.string().trim().min(1).max(200)).min(1).max(SECTIONS_MAX),
      instructions: z.string().trim().max(1500).optional(),
    }),
    ctx.body ?? {},
  );
  const r = await startSectionRewrite(id, b.headings, ctx.actor, b.instructions || null);
  await ctx.audit("calendar.rewrite_sections", id, { ...r, instructions: b.instructions || null });
  return json(r, 202);
});
