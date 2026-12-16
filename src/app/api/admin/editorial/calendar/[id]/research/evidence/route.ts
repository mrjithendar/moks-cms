import { z } from "zod";
import { getLatestResearch } from "@/lib/editorial/research-briefs";
import { CLAIM_FILTERS, CLAIM_PAGE_MAX, claimPage } from "@/lib/editorial/research-evidence";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const query = z.object({
  filter: z.enum(CLAIM_FILTERS as [string, ...string[]]).nullish(),
  limit: z.coerce.number().int().min(1).max(CLAIM_PAGE_MAX).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

/**
 * GET /api/admin/editorial/calendar/{id}/research/evidence?filter=&limit=&offset= — the claims of the item's latest
 * research brief, paged on the server (limit ≤ 50), each with whether retrieved text supports it and the evidence
 * records behind it (Phase 07, D-361). Read only.
 */
export const GET = seoRoute<{ id: string }>("editorial-item-research-evidence", { auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const q = parse(query, Object.fromEntries(ctx.query));
  const brief = await getLatestResearch(id);
  if (!brief) throw new SeoApiError("This calendar item has no research brief yet.", 404, "not_found");
  return json(claimPage(brief, { filter: (q.filter as (typeof CLAIM_FILTERS)[number] | null | undefined) ?? null, limit: q.limit, offset: q.offset }));
});
