import { getDiscoverySettings } from "@/lib/editorial/discovery";
import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { json, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/editorial/discovery/run — start topic discovery now (find_content_topics_flow, in its own pod). A run
 * started by a person asks every source that is on, whatever its interval (D-178); DataForSEO still only with its
 * interval set.
 */
export const POST = seoRoute("discovery-run", { mutating: true, rate: { max: 6, windowSeconds: 3600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  if (!(await getDiscoverySettings()).enabled) throw new SeoApiError("Topic discovery is switched off: switch it on and save first.", 409, "discovery_off");
  try {
    const r = await kickoff("find_content_topics_flow", { force: true }, { actor: ctx.actor.label });
    await ctx.audit("discovery.run", "find_content_topics_flow", { runId: r.run_id, existing: Boolean(r.existing) });
    return json({ runId: r.run_id, existing: Boolean(r.existing), href: `/admin/crewai/runs/${r.run_id}` });
  } catch (e) {
    if (e instanceof AgentError) throw new SeoApiError(`The SEO agent did not start it: ${e.message}`, e.status >= 500 ? 503 : e.status, "agent");
    throw e;
  }
});
