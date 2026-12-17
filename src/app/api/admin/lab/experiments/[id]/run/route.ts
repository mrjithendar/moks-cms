import { listRuns, runExperiment } from "@/lib/lab-experiments/lifecycle/lifecycle";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/experiments/:id/run — runs an approved, generated experiment through the trusted Terraform
 * lifecycle (KAN-213, D-418): recheck, apply, workload, evidence, destroy, independent verification. Refuses (503) while
 * no Terraform runner is wired on linux-lab, and (409) while provisioning is off. Waits queued, creating nothing, while
 * the Lab or the account cannot take it.
 * GET — the experiment's runs, with phase, outcome, timestamps and sanitised inventory before and after.
 */
export const POST = seoRoute<{ id: string }>("lab-experiment-run", { mutating: true, rate: { max: 5, windowSeconds: 600 } }, async (_req, ctx, { id }) => json(await runExperiment(ctx.actor, id)));
export const GET = seoRoute<{ id: string }>("lab-experiment-runs", { mutating: false, rate: { max: 60, windowSeconds: 600 } }, async (_req, _ctx, { id }) => json({ runs: await listRuns(id) }));
