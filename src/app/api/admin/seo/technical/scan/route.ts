import { startSeoJob } from "@/lib/seo-intel/job-flows";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/technical/scan — crawl the public site (own host only, ≤ 1 req/s by default): tech_audit_flow
 * while the SEO agent is on (D-170), the web worker otherwise.
 */
export const POST = seoRoute("technical-scan", { mutating: true, rate: { max: 3, windowSeconds: 3600 } }, async (_req, ctx) => {
  const r = await startSeoJob({ type: "technical_scan", trigger: "manual", actor: ctx.actor.label }, { dedupeKey: "seo:technical_scan:manual" });
  await ctx.audit("technical.scan", undefined, { ...r });
  return r.error ? json({ error: `The flow did not start: ${r.error}`, flow: r.flow }, 503) : json(r, 202);
});
