import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/editorial/images/[id]/regenerate: make one of a draft's images again (D-348, the review page's
 * Regenerate). The earlier version stays in the row's history and the media library; a second request while one is
 * being made is refused (409). The request starts one background job through LiteLLM, so it is rate limited.
 */
export const POST = seoRoute<{ id: string }>("editorial-image-regenerate", { mutating: true, auditPrefix: "editorial", rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Image not found.", 404, "not_found");
  const { regenerateDraftImage } = await import("@/lib/editorial/draft-images");
  return json(await regenerateDraftImage(ctx.actor, id));
});
