import { recoverRuns } from "@/lib/lab-experiments/lifecycle/lifecycle";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/cloud/runs/recover — takes over experiment runs whose worker stopped (lease expired) and cleans
 * them up, and verifies again runs that failed cleanup (they complete once the reconciler has removed what was left).
 * Idempotent; never applies anything (D-418).
 */
export const POST = seoRoute("lab-experiment-runs-recover", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx) => json(await recoverRuns(ctx.actor)));
