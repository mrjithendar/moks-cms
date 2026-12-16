import { z } from "zod";
import { confirmDecision, DecisionActionError, dismissProposal, proposeDecision } from "@/lib/editorial/decision-store";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ action: z.enum(["propose", "confirm", "dismiss"]) });

/**
 * POST /api/admin/editorial/items/{id}/decision — KAN-163 (D-386), admins only, audited: `{action: "propose"}` turns
 * the item's content decision into a proposal (a pending suggestion in Content audit or Technical SEO; retire is a note
 * on the item), `"confirm"` records an admin's confirmation of a merge or retire proposal, `"dismiss"` closes an open
 * proposal. None of them unpublishes, redirects, rewrites or deletes anything.
 */
export const POST = seoRoute<{ id: string }>("editorial-decision", { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const { action } = parse(body, ctx.body ?? {});
  const by = ctx.actor.label;
  try {
    const proposal = action === "propose" ? await proposeDecision(id, by) : action === "confirm" ? await confirmDecision(id, by) : await dismissProposal(id, by);
    await ctx.audit(`item.decision.${action}`, id, { decision: proposal.decision, state: proposal.state, recommendationId: proposal.recommendationId });
    return json({ ok: true, proposal });
  } catch (e) {
    if (e instanceof DecisionActionError) throw new SeoApiError(e.message, e.status, e.status === 404 ? "not_found" : "conflict");
    throw e;
  }
});
