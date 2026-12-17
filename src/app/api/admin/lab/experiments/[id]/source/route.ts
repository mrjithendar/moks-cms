import { experimentSource } from "@/lib/lab-experiments/generator/stage";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/experiments/:id/source — the generated source of an experiment, regenerated from its stored
 * specification: every file, the manifest with hashes and the validation (KAN-212, D-417). Read-only.
 */
export const GET = seoRoute<{ id: string }>("lab-experiment-source", { mutating: false, rate: { max: 30, windowSeconds: 600 } }, async (_req, _ctx, { id }) => json(await experimentSource(id)));
