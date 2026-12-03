import { moduleState } from "@/lib/modules";
import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { json, seoRoute } from "@/lib/seo-intel/http";
import { enqueueSeoJob } from "@/lib/seo-intel/jobs";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/x-topics/run — start X topic spikes now (capped by the monthly request cap).
 * With the SEO agent installed, starts `x_topic_spikes_flow` so every topic's counts, baseline, ratio and any X API
 * errors appear in the CrewAI run log; otherwise queues the web worker's `x_topic_counts` job.
 */
export const POST = seoRoute("x-topics-run", { mutating: true, rate: { max: 6, windowSeconds: 3600 } }, async (_req, ctx) => {
  if ((await moduleState("seo-agent")).installed) {
    try {
      const r = await kickoff("x_topic_spikes_flow", {}, { triggeredBy: "manual", actor: ctx.actor.label });
      await ctx.audit("x_topics.run", "x_topic_spikes_flow", { runId: r.run_id, existing: r.existing, via: "crewai" });
      return json({ queued: true, runId: r.run_id, existing: r.existing, href: `/admin/crewai/runs/${r.run_id}` }, 202);
    } catch (error) {
      if (error instanceof AgentError) return json({ error: `The X topic spikes flow did not start: ${error.message}` }, error.status >= 400 && error.status < 600 ? error.status : 502);
      throw error;
    }
  }
  const queued = await enqueueSeoJob({ type: "x_topic_counts", trigger: "manual", actor: ctx.actor.label }, "seo:x_topic_counts:manual");
  await ctx.audit("x_topics.run", "x_topic_counts", { queued, via: "worker" });
  return json({ queued }, 202);
});
