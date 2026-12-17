import { z } from "zod";
import { approveExperiment } from "@/lib/lab-experiments/planner";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict();

/**
 * POST /api/admin/lab/experiments/:id/approve `{digest}` — the owner approves the specification digest they reviewed,
 * only when every prerequisite was ready at the last check (at most 6 hours ago). Approval starts nothing (KAN-211).
 */
export const POST = seoRoute<{ id: string }>("lab-experiment-approve", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const { digest } = parse(body, ctx.body ?? {});
  return json({ experiment: await approveExperiment(ctx.actor, id, digest) });
});
