import { z } from "zod";
import { stopTrials } from "@/lib/model-optimisation/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ reason: z.string().trim().min(5).max(500) }).strict();

/**
 * POST /api/admin/model-optimisation/stop `{reason}` — the rollback: stop every open candidate trial and restore the
 * pinned configuration (prepared rollouts withdrawn, applied runtime settings restored, applied Git changes stopped
 * with their revert pending). Works with trials off; comparison evidence is kept (KAN-220, D-425). Admins only;
 * audit-logged (model_opt.trials.stop).
 */
export const POST = seoRoute("model-optimisation-stop", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx) => {
  const { reason } = parse(body, ctx.body ?? {});
  return json(await stopTrials(ctx.actor, reason));
});
