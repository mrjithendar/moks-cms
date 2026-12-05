import { z } from "zod";
import { startSeoJob } from "@/lib/seo-intel/job-flows";
import { backfillRange, enqueueSeoJob, type JobType } from "@/lib/seo-intel/jobs";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({
  source: z.enum(["gsc", "ga4", "both"]),
  mode: z.enum(["sync", "backfill"]).default("sync"),
  /** Backfill only: months back (1–16). */
  months: z.coerce.number().int().min(1).max(16).optional(),
});

/**
 * POST /api/admin/seo/sync — queue "sync now" (trailing window) or a manual backfill (up to 16 months). Jobs run in
 * the background worker within ~30 s; progress is in GET /api/admin/seo/sync/history. Rate-limited (5 per 10 min).
 * While the SEO agent is on, "sync now" starts gsc_sync_flow / ga4_sync_flow through the same kickoff endpoint
 * the CronJobs use (the flows run the same job); backfills stay in the web worker (they are not flows).
 */
export const POST = seoRoute("sync", { mutating: true, rate: { max: 5, windowSeconds: 600 } }, async (_req, ctx) => {
  const b = parse(body, ctx.body);
  const sources = b.source === "both" ? (["gsc", "ga4"] as const) : ([b.source] as const);
  const queued: { type: JobType; start?: string; end?: string; queued: boolean; runId?: string; error?: string }[] = [];
  for (const src of sources) {
    if (b.mode === "backfill") {
      const range = backfillRange(b.months ?? 16);
      const type: JobType = src === "gsc" ? "gsc_backfill" : "ga4_backfill";
      queued.push({ type, ...range, queued: await enqueueSeoJob({ type, trigger: "backfill", ...range, actor: ctx.actor.label }) });
    } else {
      // gsc_sync_flow / ga4_sync_flow while the SEO agent is on, the web worker otherwise (job-flows.ts, D-170).
      const type: JobType = src === "gsc" ? "gsc_sync" : "ga4_sync";
      const r = await startSeoJob({ type, trigger: "manual", actor: ctx.actor.label }, { dedupeKey: `seo:${type}:manual` });
      queued.push({ type, queued: r.queued, ...(r.runId ? { runId: r.runId } : {}), ...(r.error ? { error: r.error } : {}) });
    }
  }
  await ctx.audit(b.mode === "backfill" ? "sync.backfill" : "sync.now", b.source, { queued });
  return json({ queued }, 202);
});
