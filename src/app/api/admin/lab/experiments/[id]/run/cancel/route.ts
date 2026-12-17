import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { requestCancel, RUN_PHASES } from "@/lib/lab-experiments/lifecycle/lifecycle";
import { PostError } from "@/lib/posts";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/lab/experiments/:id/run/cancel — stops the experiment's open run: the workload is aborted and destroy starts (D-418). */
export const POST = seoRoute<{ id: string }>("lab-experiment-run-cancel", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const db = await getDb();
  const runs = await db.select().from(schema.labExperimentRun).where(eq(schema.labExperimentRun.experimentId, id));
  const open = runs.find((r) => RUN_PHASES.indexOf(r.phase as (typeof RUN_PHASES)[number]) < RUN_PHASES.indexOf("completed"));
  if (!open) throw new PostError("The experiment has no open run.", 404);
  return json(await requestCancel(ctx.actor, open.id));
});
