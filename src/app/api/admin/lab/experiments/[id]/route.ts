import { getExperiment, reviseExperiment } from "@/lib/lab-experiments/planner";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/experiments/:id — one experiment: specification and digest, last checks, waiting reasons with
 * remedies, approval and stage jobs. PATCH revises its input; a changed specification goes back to draft and needs a new
 * probe and approval (KAN-211, D-416). Admins only; audit-logged.
 */
export const GET = seoRoute<{ id: string }>("lab-experiment", {}, async (_req, _ctx, { id }) => json({ experiment: await getExperiment(id) }));

export const PATCH = seoRoute<{ id: string }>("lab-experiment-revise", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => json({ experiment: await reviseExperiment(ctx.actor, id, ctx.body ?? {}) }));
