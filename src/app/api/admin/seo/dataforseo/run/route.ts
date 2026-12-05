import { z } from "zod";
import { DFS_JOB_TYPES } from "@/lib/seo-intel/dataforseo";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";
import { startSeoJob } from "@/lib/seo-intel/job-flows";

export const dynamic = "force-dynamic";

const body = z.object({ job: z.enum(DFS_JOB_TYPES) });

/** POST /api/admin/seo/dataforseo/run — a DataForSEO job now (spend still capped by the monthly budget): its CrewAI flow while the SEO agent is on (D-170). */
export const POST = seoRoute("dataforseo-run", { mutating: true, rate: { max: 6, windowSeconds: 3600 } }, async (_req, ctx) => {
  const { job } = parse(body, ctx.body);
  const r = await startSeoJob({ type: job, trigger: "manual", actor: ctx.actor.label }, { dedupeKey: `seo:${job}:manual` });
  await ctx.audit("dataforseo.run", job, { ...r });
  return r.error ? json({ error: `The flow did not start: ${r.error}`, flow: r.flow }, 503) : json(r, 202);
});
