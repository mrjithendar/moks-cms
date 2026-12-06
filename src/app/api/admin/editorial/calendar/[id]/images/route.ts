import { listDraftImages } from "@/lib/editorial/draft-images";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/editorial/calendar/{id}/images — the images of the item's latest draft written from research (D-179):
 * each one's type, place in the article, status, media library image, alt text and its issues, credit and generation.
 */
export const GET = seoRoute<{ id: string }>("editorial-item-images", { auditPrefix: "editorial" }, async (_req, _ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  return json({ images: await listDraftImages(id) });
});
