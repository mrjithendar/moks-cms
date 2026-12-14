import { acceptReverifyOutput, ReverifyError } from "@/lib/editorial/reverify";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/posts/{id}/reverify/accept — Accept new output (D-299, KAN-134): the output a command printed at the
 * last re-verification becomes its golden output (the latest good one, no history), and its drift warning goes. Body:
 * `{mode, command}`. Admins only, audited. The live post is never changed.
 */
export const POST = seoRoute<{ id: string }>("post-reverify-accept", { mutating: true, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Post not found.", 404, "not_found");
  try {
    const out = await acceptReverifyOutput(ctx.actor, id, ctx.body);
    await ctx.audit("post.reverify_accept", id, { drift: out.drift });
    return json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof ReverifyError) throw new SeoApiError(e.message, e.status, e.status === 404 ? "not_found" : e.status === 400 ? "invalid" : "conflict");
    throw e;
  }
});
