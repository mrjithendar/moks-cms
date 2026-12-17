import { z } from "zod";
import { reviewProposal } from "@/lib/lab-learning/store";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ action: z.enum(["review", "reject"]), note: z.string().trim().max(1000).default("") }).strict();

/**
 * PATCH /api/admin/lab/learning/proposals/:id `{action: "review" | "reject", note?}` — an admin marks a draft reviewed
 * (a person writes the change as a pull request) or rejected (KAN-218, D-423). Final either way; nothing is promoted or
 * applied. Admins only; audit-logged (lab.learning.proposal.review / reject).
 */
export const PATCH = seoRoute<{ id: string }>("lab-learning-proposal-review", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) return json({ error: "No such proposal.", code: "not_found" }, 404);
  const { action, note } = parse(body, ctx.body ?? {});
  return json({ proposal: await reviewProposal(ctx.actor, id, action, note) });
});
