import { json, seoRoute } from "@/lib/seo-intel/http";
import { enqueueSeoJob } from "@/lib/seo-intel/jobs";

export const dynamic = "force-dynamic";

/** POST /api/admin/seo/x-topics/run — queue the X topic spikes job now (still capped by the monthly request cap). */
export const POST = seoRoute("x-topics-run", { mutating: true, rate: { max: 6, windowSeconds: 3600 } }, async (_req, ctx) => {
  const queued = await enqueueSeoJob({ type: "x_topic_counts", trigger: "manual", actor: ctx.actor.label }, "seo:x_topic_counts:manual");
  await ctx.audit("x_topics.run", "x_topic_counts", { queued });
  return json({ queued }, 202);
});
