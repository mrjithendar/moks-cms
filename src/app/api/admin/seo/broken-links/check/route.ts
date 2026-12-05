import { startSeoJob } from "@/lib/seo-intel/job-flows";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/seo/broken-links/check — run the broken-link check now: link_check_flow while the SEO agent is on (D-170), the background worker otherwise. */
export const POST = seoRoute("broken-links-check", { mutating: true, rate: { max: 3, windowSeconds: 600 } }, async (_req, ctx) => {
  const r = await startSeoJob({ type: "link_check", trigger: "manual", actor: ctx.actor.label }, { dedupeKey: `seo:link_check:manual:${new Date().toISOString().slice(0, 16)}` });
  await ctx.audit("links.check", undefined, { ...r });
  return r.error ? json({ error: `The flow did not start: ${r.error}`, flow: r.flow }, 503) : json(r, 202);
});
