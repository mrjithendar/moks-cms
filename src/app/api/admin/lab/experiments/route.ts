import { runtimeEnv } from "@/lib/runtime-env";
import { createExperiment, listExperiments, planningEnabled } from "@/lib/lab-experiments/planner";
import { RECIPES } from "@/lib/lab-experiments/spec";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/experiments — designed cloud experiments (KAN-211, D-416), the recipes in Git and whether cloud
 * planning is on. POST makes a draft from a recipe: `{recipeId, experimentId, teardownOwner, accountId?, region?,
 * budgetUsd?, deadline?, title?, calendarItemId?}`. An unsupported provider or any emulator endpoint is refused.
 * Nothing is probed or provisioned. Admins only; audit-logged (lab.experiment.*).
 */
export const GET = seoRoute("lab-experiments", {}, async () =>
  json({
    planning: planningEnabled(await runtimeEnv()),
    recipes: Object.values(RECIPES).map((r) => ({ id: r.id, version: r.version, title: r.title, researchQuestion: r.researchQuestion })),
    experiments: await listExperiments(),
  }),
);

export const POST = seoRoute("lab-experiments-create", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => json({ experiment: await createExperiment(ctx.actor, ctx.body ?? {}) }, 201));
