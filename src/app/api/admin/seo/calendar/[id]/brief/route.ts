import { suggestBriefForItem } from "@/lib/seo-intel/calendar";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/calendar/{id}/brief — fill empty starter brief fields (intent, audience, outline, code examples,
 * diagrams, internal links, reading time, category/cluster) for a manual or sparse item. Never overwrites existing text.
 */
export const POST = seoRoute<{ id: string }>("calendar-brief", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const r = await suggestBriefForItem(id);
  await ctx.audit("calendar.brief_suggest", id, r);
  return json(r);
});
