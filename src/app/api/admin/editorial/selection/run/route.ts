import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { json, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/editorial/selection/run — score, select by the owner's rules, plan and add to the calendar now. */
export const POST = seoRoute("selection-run", { mutating: true, rate: { max: 6, windowSeconds: 3600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  try {
    const r = await kickoff("editorial_selection_flow", { actor: ctx.actor.label }, { actor: ctx.actor.label });
    await ctx.audit("selection.run", "editorial_selection_flow", { runId: r.run_id });
    return json({ runId: r.run_id, href: `/admin/crewai/runs/${r.run_id}` });
  } catch (e) {
    if (e instanceof AgentError) throw new SeoApiError(`The SEO agent did not start it: ${e.message}`, e.status >= 500 ? 503 : e.status, "agent");
    throw e;
  }
});
