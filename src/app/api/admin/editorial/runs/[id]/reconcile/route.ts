import { z } from "zod";
import { resolveUncertainStage } from "@/lib/editorial/stage-checkpoints";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/editorial/runs/{id}/reconcile — `{ stage, outcome, note? }`: a person settles a side effect the agent
 * could not confirm or rule out (KAN-206, D-411). `happened`: it is recorded as made and a rerun reuses it;
 * `not_happened`: the stage runs again under the same idempotency key. Audited as editorial.run.reconcile in the same
 * transaction. Admins only.
 */
export const POST = seoRoute<{ id: string }>(
  "editorial-run-reconcile",
  { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" },
  async (_req, ctx, { id }) => {
    const b = parse(
      z.object({ stage: z.string().regex(/^[a-z0-9_.:-]{1,80}$/), outcome: z.enum(["happened", "not_happened"]), note: z.string().trim().max(300).default("") }),
      ctx.body ?? {},
    );
    return json(await resolveUncertainStage(id, b, ctx.actor));
  },
);
