import { probeExperiment } from "@/lib/lab-experiments/planner";
import { liveProbeDeps } from "@/lib/lab-experiments/probes-live";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/experiments/:id/probe — checks every prerequisite read-only (tools, linux-lab, account, identity,
 * region, capabilities, quotas, execution role boundary, budget, deadline, teardown owner). Missing ones become waiting
 * reasons with remedies, and the owner is told once per new set. Provisions nothing (KAN-211, D-416).
 */
export const POST = seoRoute<{ id: string }>("lab-experiment-probe", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx, { id }) => json(await probeExperiment(ctx.actor, id, { probes: liveProbeDeps() })));
