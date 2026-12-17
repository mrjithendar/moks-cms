import { cancelExperiment } from "@/lib/lab-experiments/planner";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/lab/experiments/:id/cancel — cancels a plan that is not queued; nothing exists to tear down (KAN-211). */
export const POST = seoRoute<{ id: string }>("lab-experiment-cancel", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => json({ experiment: await cancelExperiment(ctx.actor, id) }));
