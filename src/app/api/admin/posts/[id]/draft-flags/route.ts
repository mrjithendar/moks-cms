import { z } from "zod";
import { DraftFlagError, resolveDraftFlag } from "@/lib/editorial/draft-flags";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.union([z.object({ message: z.string().min(1).max(4000) }), z.object({ incomplete: z.literal(true) })]);

/**
 * POST /api/admin/posts/{id}/draft-flags — `{message}` or `{incomplete: true}`: a person marks a fact-check error of
 * the post's AI draft fixed (D-198). It stops blocking validation and scheduling, and a Validation-failed item is
 * checked again at once. Admins only (seoRoute), audited.
 */
export const POST = seoRoute<{ id: string }>("post-draft-flags", { mutating: true, rate: { max: 60, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Post not found.", 404, "not_found");
  const target = parse(body, ctx.body ?? {});
  try {
    const out = await resolveDraftFlag(ctx.actor, id, target);
    await ctx.audit("draft_flag.resolve", id, { ...out, ...("message" in target ? { message: target.message.slice(0, 500) } : { incomplete: true }) });
    return json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof DraftFlagError) throw new SeoApiError(e.message, e.status, e.status === 404 ? "not_found" : "conflict");
    throw e;
  }
});
