import { getLatestResearch, listResearch } from "@/lib/editorial/research-briefs";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/editorial/calendar/{id}/research — the research briefs of a calendar item (D-179): the latest in full
 * (findings, claims with their sources, conflicts, gaps, outline, internal links) and the earlier ones listed.
 */
export const GET = seoRoute<{ id: string }>("editorial-item-research", { auditPrefix: "editorial" }, async (_req, _ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const [latest, history] = await Promise.all([getLatestResearch(id), listResearch(id, 20)]);
  return json({ latest, history });
});
