import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { json, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/editorial/selection/run — rank the valid topics and schedule the best (at most five, or all valid topics when Topic ranking says so) now (schedule_topic_flow, D-178). */
export const POST = seoRoute("selection-run", { mutating: true, rate: { max: 6, windowSeconds: 3600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  try {
    const r = await kickoff("schedule_topic_flow", { actor: ctx.actor.label }, { actor: ctx.actor.label });
    await ctx.audit("schedule.run", "schedule_topic_flow", { runId: r.run_id });
    return json({ runId: r.run_id, href: `/admin/crewai/runs/${r.run_id}` });
  } catch (e) {
    if (e instanceof AgentError) throw new SeoApiError(`The SEO agent did not start it: ${e.message}`, e.status >= 500 ? 503 : e.status, "agent");
    throw e;
  }
});
