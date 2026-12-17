import { z } from "zod";
import { applyRollout, promoteRollout, reverseRollout } from "@/lib/model-optimisation/store";
import { json, parse, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const ref = z.string().trim().min(3).max(300).optional();
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("apply"), changeRef: ref }).strict(),
  z.object({ action: z.literal("promote") }).strict(),
  z.object({ action: z.literal("reverse"), reason: z.string().trim().min(5).max(500), revertRef: ref }).strict(),
]);

/**
 * PATCH /api/admin/model-optimisation/rollouts/:id `{action: "apply" | "promote" | "reverse", …}` (KAN-220, D-425):
 * - apply: a runtime-setting owner is set by this admin action (the earlier value is kept); a Git owner needs the
 *   reference of the reviewed pull request that made the change (`changeRef`). Trials must be on.
 * - promote: the applied candidate is pinned as the next version; the previous version is kept. Trials must be on.
 * - reverse `{reason, revertRef?}`: the pinned configuration is restored (the runtime setting's earlier value, or the
 *   revert pull request's reference for Git); a promoted rollout re-pins what it replaced. Works with trials off.
 * Admins only; audit-logged (model_opt.rollout.apply / promote / reverse).
 */
export const PATCH = seoRoute<{ id: string }>("model-optimisation-rollout-step", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) return json({ error: "No such rollout.", code: "not_found" }, 404);
  const input = parse(body, ctx.body ?? {});
  const rollout = input.action === "apply" ? await applyRollout(ctx.actor, id, { changeRef: input.changeRef }) : input.action === "promote" ? await promoteRollout(ctx.actor, id) : await reverseRollout(ctx.actor, id, { reason: input.reason, revertRef: input.revertRef });
  return json({ rollout });
});
