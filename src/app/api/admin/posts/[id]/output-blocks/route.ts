import { z } from "zod";
import { applyOutputAction, OutputActionError } from "@/lib/editorial/output-actions";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";
// Record now waits for one lab run (the agent's lab timeout, a few minutes at most).
export const maxDuration = 330;

const body = z.object({
  index: z.number().int().min(0).max(500),
  action: z.enum(["insert", "record", "remove"]),
  baseVersion: z.number().int().min(1),
  firstLine: z.string().max(200),
});

/**
 * POST /api/admin/posts/{id}/output-blocks — a person acts on one command output block of an AI draft (D-206):
 * insert its recorded output, record it now in the lab, or remove it. Applied to the saved article at `baseVersion`;
 * the block's output-check errors are then marked fixed in that person's name. Admins only (seoRoute), audited.
 */
export const POST = seoRoute<{ id: string }>("post-output-blocks", { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Post not found.", 404, "not_found");
  const input = parse(body, ctx.body ?? {});
  try {
    const out = await applyOutputAction(ctx.actor, id, input);
    await ctx.audit(`output_block.${input.action}`, id, { index: input.index, firstLine: input.firstLine.slice(0, 200), ...out });
    return json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof OutputActionError) throw new SeoApiError(e.message, e.status, e.status === 404 ? "not_found" : e.status === 409 ? "conflict" : "upstream");
    throw e;
  }
});
