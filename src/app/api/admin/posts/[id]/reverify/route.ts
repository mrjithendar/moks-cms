import { requestReverify, ReverifyError } from "@/lib/editorial/reverify";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/posts/{id}/reverify — Re-verify (D-291, KAN-131): the published post's lab-verified commands run
 * again in the lab, before any post the weekly round would take. The live post is never changed. Admins only, audited.
 */
export const POST = seoRoute<{ id: string }>("post-reverify", { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Post not found.", 404, "not_found");
  try {
    const out = await requestReverify(ctx.actor, id);
    await ctx.audit("post.reverify", id, { started: out.started });
    return json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof ReverifyError) throw new SeoApiError(e.message, e.status, e.status === 404 ? "not_found" : "conflict");
    throw e;
  }
});
