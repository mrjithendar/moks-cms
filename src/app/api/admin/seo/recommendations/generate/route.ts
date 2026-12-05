import { startSeoJob } from "@/lib/seo-intel/job-flows";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/seo/recommendations/generate — a rules (+ optional LLM) run: recommendations_flow while the SEO agent is on (D-170). Works with the LLM disabled. */
export const POST = seoRoute("recommendations-generate", { mutating: true, rate: { max: 5, windowSeconds: 600 } }, async (_req, ctx) => {
  const r = await startSeoJob({ type: "recommendations", trigger: "manual", actor: ctx.actor.label }, { dedupeKey: "seo:recommendations:manual" });
  await ctx.audit("recommendations.generate", undefined, { ...r });
  return r.error ? json({ error: `The flow did not start: ${r.error}`, flow: r.flow }, 503) : json(r, 202);
});
