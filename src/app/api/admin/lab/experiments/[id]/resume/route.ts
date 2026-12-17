import { resumeExperiment } from "@/lib/lab-experiments/planner";
import { liveProbeDeps } from "@/lib/lab-experiments/probes-live";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/experiments/:id/resume — after the owner fixed what was missing: rechecks drift and every
 * prerequisite, then queues the generate stage once for the approved digest; resuming again returns the same job
 * (KAN-211, D-416). With LAB_CLOUD_PLANNING=off it starts nothing.
 */
export const POST = seoRoute<{ id: string }>("lab-experiment-resume", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => json(await resumeExperiment(ctx.actor, id, { probes: liveProbeDeps() })));
