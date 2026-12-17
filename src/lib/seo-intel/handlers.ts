import { weeklyDrafts } from "./drafts";
import { registerSeoHandler } from "./jobs";
import { refreshKeywords, trackedAlerts } from "./keywords";
import { sendDraftDigest } from "./notify";
import { captureDraftOutcomes } from "./publish";
import { captureOutcomes, generateRecommendations } from "./recommendations";
import { generateReport } from "./reports";
import { runTechnicalScan } from "./technical";

/**
 * Entry point for the job queue: importing this module registers every SEO analysis handler with jobs.ts, then
 * re-exports the queue handler. Kept separate so jobs.ts has no import cycle with the analysis modules.
 */
registerSeoHandler("recommendations", async (ctx) => {
  const r = await generateRecommendations({ now: ctx.now });
  return { status: "succeeded", rows: r.created + r.refreshed, detail: r };
});
registerSeoHandler("technical_scan", (ctx) => runTechnicalScan(ctx));
registerSeoHandler("report_weekly", async (ctx) => {
  const r = await generateReport("weekly", ctx.payload.trigger === "schedule" ? "schedule" : "manual", ctx.now);
  return { status: "succeeded", rows: 1, detail: r };
});
registerSeoHandler("report_monthly", async (ctx) => {
  const r = await generateReport("monthly", ctx.payload.trigger === "schedule" ? "schedule" : "manual", ctx.now);
  return { status: "succeeded", rows: 1, detail: r };
});
registerSeoHandler("outcomes", async (ctx) => {
  // Calendar articles' outcomes (D-156) are measured with the recommendations' and drafts'.
  const topics = await (await import("../editorial/feedback")).captureTopicOutcomes(ctx.now);
  // KAN-222 (D-427): the window after an accepted refresh, next to the window before it (an observation).
  const { getDb } = await import("@/db");
  const attention = await (await import("./attention/store")).captureAttentionOutcomes(await getDb(), ctx.now);
  return { status: "succeeded", rows: (await captureOutcomes(ctx.now)) + (await captureDraftOutcomes(ctx.now)) + topics.added + topics.measured + attention };
});

registerSeoHandler("drafts_weekly", async () => {
  // Ask the Blog gaps are re-clustered weekly, whatever the orchestrator.
  await (await import("../seo-agent/gaps")).clusterAskGaps().catch(() => 0);
  // v4: in crewai mode this job type is never scheduled here (the weekly_recommendations_flow CronJob owns it); a
  // manual "Run now" starts that flow instead of the web app's own weekly drafts.
  const viaFlow = await (await import("../seo-agent/orchestrate")).weekly("sync page");
  if (viaFlow) return { status: "succeeded", rows: 0, detail: { orchestrator: "crewai", runId: viaFlow.run_id, existing: viaFlow.existing } };
  const r = await weeklyDrafts();
  return { status: r.skipped && r.skipped !== "nothing_to_do" ? "skipped" : "succeeded", rows: r.queued, detail: r };
});
registerSeoHandler("auto_links", async (ctx) => {
  const r = await (await import("./auto-links")).runAutoLinks(ctx.db, ctx.settings, ctx.now);
  return { status: r.failed.length && !r.published ? "failed" : r.failed.length ? "partial" : "succeeded", rows: r.links, detail: r, ...(r.failed.length ? { error: `${r.failed.length} article(s) not auto-linked; see their drafts.` } : {}) };
});
registerSeoHandler("link_check", async (ctx) => {
  const r = await (await import("./broken-links")).runLinkCheck(ctx.db, ctx.settings, ctx.now);
  return { status: "succeeded", rows: r.checked, detail: r };
});
registerSeoHandler("drafts_digest", async (ctx) => {
  const r = await sendDraftDigest(ctx.now);
  return { status: r.sent ? "succeeded" : "skipped", rows: r.drafts, detail: r };
});

registerSeoHandler("keywords_refresh", async (ctx) => {
  const r = await refreshKeywords({ now: ctx.now });
  const alerts = await trackedAlerts(ctx.now);
  return { status: "succeeded", rows: r.clustered, detail: { ...r, alerts: alerts.length } };
});

registerSeoHandler("dataforseo_keywords", async (ctx) => (await import("./dataforseo")).runKeywordMetrics(ctx));
registerSeoHandler("serp_ranks", async (ctx) => (await import("./dataforseo")).runSerpRanks(ctx));
registerSeoHandler("backlinks", async (ctx) => (await import("./dataforseo")).runBacklinks(ctx));
registerSeoHandler("x_topic_counts", async (ctx) => (await import("./x-topics")).runXTopicCounts(ctx));
registerSeoHandler("ai_visibility", async (ctx) => (await import("./ai-visibility")).runAiVisibility(ctx));
registerSeoHandler("content_maintenance", async (ctx) => {
  const maint = await import("../editorial/maintenance");
  // D-439: under the emergency control's Drain or Stop the scan waits (no Lab check queued, no correction to review).
  const held = await maint.maintenanceHold();
  if (held) return { status: "skipped", rows: 0, detail: { held } };
  const r = await maint.runContentMaintenance({ db: ctx.db, now: ctx.now });
  return { status: r.failed && r.failed === r.posts ? "failed" : r.failed ? "partial" : "succeeded", rows: r.scanned, detail: r as unknown as Record<string, unknown> };
});

export { seoJobHandler, runSeoJob } from "./jobs";
export { draftJobHandler } from "./drafts";
export { verifyJobHandler } from "./publish";
export { submissionJobHandler } from "./submission";
