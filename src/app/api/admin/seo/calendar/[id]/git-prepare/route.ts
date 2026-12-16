import { prepareParkedGitItem } from "@/lib/editorial/git-import";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/calendar/{id}/git-prepare — "Add images and check" on a Git article that waits in the calendar with
 * nothing prepared (D-366): the path of a new push (add_images_to_draft_flow, lab check, quality check). Without publish
 * rights: a person approves it once its checks pass.
 */
export const POST = seoRoute<{ id: string }>("calendar-git-prepare", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const r = await prepareParkedGitItem(id, ctx.actor);
  await ctx.audit("calendar.git_prepare", id, r);
  return json(r, 201);
});
