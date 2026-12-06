import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { json, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/editorial/validation/run — validate the new topics now (validate_calendar_topic_flow, D-178). */
export const POST = seoRoute("validation-run", { mutating: true, rate: { max: 6, windowSeconds: 3600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  try {
    const r = await kickoff("validate_calendar_topic_flow", { actor: ctx.actor.label }, { actor: ctx.actor.label });
    await ctx.audit("validation.run", "validate_calendar_topic_flow", { runId: r.run_id });
    return json({ runId: r.run_id, href: `/admin/crewai/runs/${r.run_id}` });
  } catch (e) {
    if (e instanceof AgentError) throw new SeoApiError(`The SEO agent did not start it: ${e.message}`, e.status >= 500 ? 503 : e.status, "agent");
    throw e;
  }
});
