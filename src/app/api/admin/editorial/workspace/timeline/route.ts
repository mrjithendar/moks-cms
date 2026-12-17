import { z } from "zod";
import { canSeeTraces } from "@/lib/editorial/lineage";
import { TIMELINE_PAGE_MAX, TIMELINE_PAGE_SIZE, timelineIdsForKey, timelineOf } from "@/lib/editorial/timeline";
import { json, parse, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const query = z.object({
  key: z.string().max(80),
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  size: z.coerce.number().int().min(1).max(TIMELINE_PAGE_MAX).default(TIMELINE_PAGE_SIZE),
});

/**
 * GET /api/admin/editorial/workspace/timeline?key=c:<uuid>|t:<uuid>&page=&size= — one page of a Calendar row's
 * execution timeline (KAN-180, D-392): its flow runs with cost, lifecycle changes, pipeline states and audited actions,
 * oldest first within the page; without `page`, the last page (the newest entries). Admins only, read only. No prompts,
 * model answers or audit details are returned.
 */
export const GET = seoRoute("editorial-item-timeline", { auditPrefix: "editorial" }, async (_req, ctx) => {
  const q = parse(query, Object.fromEntries(ctx.query));
  const ids = await timelineIdsForKey(q.key);
  if (!ids) throw new SeoApiError("This Calendar item is no longer there. Reload the page.", 404, "not_found");
  // KAN-205: trace ids and links only for a real admin (not a demo account reading as one).
  return json(await timelineOf(ids, { page: q.page ?? null, pageSize: q.size, traceLinks: canSeeTraces(ctx.user) }));
});
