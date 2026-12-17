import { createHash, timingSafeEqual } from "node:crypto";
import { context, propagation } from "@opentelemetry/api";
import { log } from "../log";
import { lineageAttributes, lineageExportEnabled, parseLineageBaggage } from "../lineage";
import { withSpan } from "../trace";
import { DraftError } from "../seo-intel/drafts";
import * as cb from "./callbacks";
import * as v4 from "./callbacks-v4";
import * as news from "../news/callbacks";
import * as promo from "./callbacks-promotion";
import * as skills from "./skills";
import { crewConfigsCallback } from "../crewai/crews";
import { runHistoryCallbackSettings } from "../crewai/runs";
import { callbackPort, callbackToken } from "./config";

/**
 * Cluster-internal callback API for the seo-agent service (docs/seo/AGENTS.md "Callback API").
 *
 * A separate listener in the web process (SEO_AGENT_CALLBACK_PORT, default 9465; on when SEO_AGENT_CALLBACK_TOKEN is set, off with SEO_ORCHESTRATOR=legacy),
 * like the metrics port: the Istio VirtualService routes the public site to port 3000 only, so nothing on the internet
 * can reach this; the NetworkPolicy admits only seo-agent pods; every request needs SEO_AGENT_CALLBACK_TOKEN.
 */
export type CallbackResponse = { status: number; body: unknown };
export type CallbackHeaders = Record<string, string | string[] | undefined>;

const header = (h: CallbackHeaders, name: string): string | undefined => {
  const v = h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

/** A claim-pilot callback, its refusals answered as the other callbacks' (status, { error, code }). */
async function claimPilot<T>(fn: (p: typeof import("../editorial/claim-pilot")) => Promise<T>): Promise<T> {
  const p = await import("../editorial/claim-pilot");
  try {
    return await fn(p);
  } catch (e) {
    if (e instanceof p.ClaimPilotError) throw new cb.CallbackError(e.message, e.status, e.code);
    throw e;
  }
}

const ROUTES: [method: string, pattern: RegExp, handler: (m: RegExpExecArray, body: unknown, q: URLSearchParams, h: CallbackHeaders) => Promise<unknown>][] = [
  // News desk (docs/news/ARCHITECTURE.md): fetch, draft creation, covers, notifications. Never publishing.
  ["POST", /^\/news\/fetch$/, (_m, b) => news.newsFetch(b)],
  ["POST", /^\/news\/schedule-calendar$/, (_m, b) => news.newsScheduleToCalendar(b)],
  ["GET", /^\/news\/site-signals$/, () => news.newsSiteSignals()],
  ["POST", /^\/news\/notify$/, (_m, b) => news.newsNotify(b)],
  ["POST", /^\/news\/performance$/, () => news.newsCollectPerformance()],
  // Crew jobs whose intake includes the content ideas: put the best matching ideas on the calendar and draft them.
  ["POST", /^\/jobs\/ideas$/, (_m, b) => news.jobsDraftIdeas(b)],
  // Custom crews and flows made in the admin (crew-jobs plan PR 6): the enabled specs, and a flow's draft step.
  // The crews and flows defined by a spec that are on (lib/crewai/catalog.ts), and the agent's flows switched off here.
  ["GET", /^\/custom-crews$/, async () => (await import("../crewai/catalog")).servedSpecs("crew")],
  ["GET", /^\/custom-flows$/, async () => (await import("../crewai/catalog")).servedSpecs("flow")],
  ["GET", /^\/flow-switches$/, async () => (await import("../crewai/catalog")).flowSwitches()],
  ["POST", /^\/custom\/drafts$/, (_m, b) => news.customSaveDraft(b)],
  // Promotion (docs/seo/PROMOTION.md): channel opportunities, drafted posts and content ideas. Never posting.
  ["POST", /^\/promotion\/collect$/, (_m, b) => promo.promoCollect(b)],
  ["POST", /^\/promotion\/articles\/([^/]+)\/drafts$/, (m, b) => promo.promoSaveDrafts(m[1]!, b)],
  ["POST", /^\/promotion\/ideas\/signals$/, () => promo.promoIdeaSignals()],
  ["POST", /^\/promotion\/ideas$/, (_m, b) => promo.promoSaveIdeas(b)],
  // Agent skills (D-96): the enabled skills the crews match to each run. Read only.
  ["GET", /^\/skills$/, () => skills.agentSkills()],
  // Crew configuration (CrewAI console → Crews, D-98): the active version of each crew. Read only.
  ["GET", /^\/crew-configs$/, () => crewConfigsCallback()],
  // Hybrid RAG reindex flow (D-107, lib/rag/callbacks.ts): the posts and what happens to each, one post synced now, the
  // rest handed to the background sync jobs. This server writes cms_content with its own token; the agent never does.
  ["GET", /^\/rag\/posts$/, async () => (await import("../rag/callbacks")).ragPostsCallback()],
  ["POST", /^\/rag\/posts\/sync$/, async (_m, b) => (await import("../rag/callbacks")).ragSyncPostCallback(b)],
  ["POST", /^\/rag\/posts\/queue$/, async (_m, b) => (await import("../rag/callbacks")).ragQueuePostsCallback(b)],
  // X topic spikes flow (D-140, lib/seo-intel/x-topics-callbacks.ts): the web app holds X_BEARER_TOKEN and queries
  // X API one topic at a time; the flow logs every topic's counts and baseline and finalises spikes as calendar ideas.
  ["GET", /^\/x-topics\/plan$/, async () => (await import("../seo-intel/x-topics-callbacks")).xTopicsPlanCallback()],
  ["POST", /^\/x-topics\/check$/, async (_m, b) => (await import("../seo-intel/x-topics-callbacks")).xTopicsCheckCallback(b)],
  ["POST", /^\/x-topics\/finish$/, async (_m, b) => (await import("../seo-intel/x-topics-callbacks")).xTopicsFinishCallback(b)],
  // Topic discovery (D-150, lib/editorial/discovery.ts): the web app holds X_BEARER_TOKEN and makes the X requests;
  // the flow fetches news itself, merges stories by meaning and stores topic candidates here. Never drafts or publishes.
  ["GET", /^\/editorial\/discovery\/plan$/, async () => (await import("../editorial/discovery")).discoveryPlan()],
  ["POST", /^\/editorial\/discovery\/x$/, async (_m, b) => (await import("../editorial/discovery")).discoveryX(b)],
  ["GET", /^\/editorial\/discovery\/seo-signals$/, async () => (await import("../editorial/discovery")).discoverySeoSignals()],
  ["POST", /^\/editorial\/discovery\/candidates$/, async (_m, b) => (await import("../editorial/discovery")).saveCandidates(b)],
  ["POST", /^\/editorial\/discovery\/finish$/, async (_m, b) => (await import("../editorial/discovery")).discoveryFinish(b)],
  ["POST", /^\/editorial\/discovery\/dataforseo$/, async (_m, b) => (await import("../editorial/discovery")).discoveryDataForSeo(b)],
  // Topic validation and scheduling (D-178, lib/editorial/topic-flows.ts): atomic claims, verdicts, ranking, calendar dates.
  ["POST", /^\/editorial\/topics\/validation\/claim$/, async (_m, b) => (await import("../editorial/topic-flows")).validationClaimCallback(b)],
  ["POST", /^\/editorial\/topics\/validation\/result$/, async (_m, b) => (await import("../editorial/topic-flows")).validationResultCallback(b)],
  ["POST", /^\/editorial\/topics\/schedule\/candidates$/, async (_m, b) => {
    const flows = await import("../editorial/topic-flows");
    // KAN-239: `peek` is the 30-minute schedule's precheck (read only); anything else is a scheduling run's read.
    return b && typeof b === "object" && (b as { peek?: unknown }).peek === true ? flows.schedulePeekCallback(b) : flows.scheduleCandidatesCallback(b);
  }],
  ["POST", /^\/editorial\/topics\/schedule\/commit$/, async (_m, b) => (await import("../editorial/topic-flows")).scheduleCommitCallback(b)],
  // Article quality validation (D-180, lib/editorial/quality/callbacks.ts): the Visual Auditor reads each image's file and
  // reports its audit; the Editorial Quality Reviewer reads the article and reports its review. Neither changes the post.
  ["GET", /^\/editorial\/quality\/runs\/([^/]+)\/images$/, async (m) => (await import("../editorial/quality/callbacks")).qualityImages(m[1]!)],
  ["GET", /^\/editorial\/quality\/runs\/([^/]+)\/images\/([^/]+)$/, async (m) => (await import("../editorial/quality/callbacks")).qualityImageData(m[1]!, decodeURIComponent(m[2]!))],
  ["POST", /^\/editorial\/quality\/runs\/([^/]+)\/visual$/, async (m, b) => (await import("../editorial/quality/callbacks")).qualityVisualResult(m[1]!, b)],
  ["GET", /^\/editorial\/quality\/runs\/([^/]+)\/article$/, async (m) => (await import("../editorial/quality/callbacks")).qualityArticle(m[1]!)],
  ["POST", /^\/editorial\/quality\/runs\/([^/]+)\/editorial$/, async (m, b) => (await import("../editorial/quality/callbacks")).qualityEditorialResult(m[1]!, b)],
  // Research, drafting and images (D-179): content_research_agent_flow stores its brief, draft_topic_flow reads it,
  // add_images_to_draft_flow plans and follows the draft's images. Never publishes or schedules.
  ["POST", /^\/editorial\/research$/, async (_m, b) => (await import("../editorial/research-briefs")).researchSaveCallback(b)],
  ["POST", /^\/editorial\/research\/([^/]+)\/checkpoint$/, async (m, b) => (await import("../editorial/checkpoints")).checkpointReuseCallback(m[1]!, b)],
  // KAN-206 (D-411): the agent's stage ledger (seo-agent app/workflows/stages.py WebCheckpointStore): start, commit,
  // mark, latest, invalidate, effect, count_uncertain. Records stage attempts; never publishes or changes a post.
  ["POST", /^\/flows\/stage-checkpoints$/, async (_m, b) => (await import("../editorial/stage-checkpoints")).stageCheckpointCallback(b)],
  ["POST", /^\/editorial\/research\/search$/, async (_m, b) => (await import("../editorial/research-briefs")).researchSearchCallback(b)],
  // Web research (D-191): live Google searches through DataForSEO for the researcher, recorded per run.
  ["POST", /^\/editorial\/research\/web-search$/, async (_m, b) => (await import("../editorial/web-research")).webSearchCallback(b)],
  ["POST", /^\/editorial\/research\/official-site$/, async (_m, b) => (await import("../editorial/web-research")).officialSiteCallback(b)],
  // Release versions (D-214): official registry APIs only (Terraform Registry, HashiCorp releases, PyPI, npm).
  ["POST", /^\/editorial\/research\/release-versions$/, async (_m, b) => (await import("../editorial/release-versions")).releaseVersionsCallback(b)],
  ["GET", /^\/editorial\/research\/([^/]+)\/latest$/, async (m, _b, q) => (await import("../editorial/research-briefs")).researchLatestCallback(m[1]!, q)],
  ["POST", /^\/editorial\/calendar\/([^/]+)\/images\/plan$/, async (m, b) => (await import("../editorial/draft-images")).draftImagesPlanCallback(m[1]!, b)],
  ["POST", /^\/editorial\/calendar\/([^/]+)\/images\/settle$/, async (m, b) => (await import("../editorial/draft-images")).draftImagesSettleCallback(m[1]!, b)],
  // An article pushed from Git (D-201): add_images_to_draft_flow runs its marked commands in the lab first.
  ["POST", /^\/editorial\/calendar\/([^/]+)\/git-lab\/source$/, async (m, b) => (await import("../editorial/git-import")).gitLabSourceCallback(m[1]!, b)],
  ["POST", /^\/editorial\/calendar\/([^/]+)\/git-lab\/report$/, async (m, b) => (await import("../editorial/git-import")).gitLabReportCallback(m[1]!, b)],
  // Signed Lab evidence v3 (KAN-195, D-408, lib/lab/evidence-ingest.ts): the CMS checks and countersigns a Lab run's evidence.
  ["POST", /^\/lab\/evidence$/, async (_m, b) => (await import("../lab/evidence-ingest")).labEvidenceCallback(b)],
  // Lab media (KAN-215, D-420, lib/lab-experiments/media/callback.ts): the Lab Manager posts recipe-runner captures and
  // offline FFmpeg renders; the CMS runs the same safety checks as the admin route. Never approves or copies to R2.
  ["POST", /^\/lab\/experiments\/([a-z0-9][a-z0-9-]+)\/media$/, async (m, b) => (await import("../lab-experiments/media/callback")).labMediaCallback(m[1]!, b)],
  // D-432: the Lab Manager's FFmpeg pass that brands clips and recordings with the MOKS-Labs mark.
  ["POST", /^\/lab\/media\/brand$/, async (_m, b) => (await import("../lab-brand/motion-callback")).labMotionBrandCallback(b)],
  // Weekly re-verification of published posts (D-291, lib/editorial/reverify.ts): the next due post and its stored
  // lab-verified commands, then the results. The live post is never changed.
  ["POST", /^\/editorial\/reverify\/next$/, async (_m, b) => (await import("../editorial/reverify")).reverifyNextCallback(b)],
  ["POST", /^\/editorial\/reverify\/report$/, async (_m, b) => (await import("../editorial/reverify")).reverifyReportCallback(b)],
  // KAN-238 claim verification pilot (lib/editorial/claim-pilot.ts): claim_verification_flow reads an opted-in draft's
  // text and revision, and reports moks-rag's per-claim verdicts for it. Never edits, approves or publishes.
  ["GET", /^\/editorial\/claims\/([^/]+)$/, async (m) => claimPilot((p) => p.claimsSourceCallback(m[1]!))],
  ["POST", /^\/editorial\/claims\/([^/]+)\/result$/, async (m, b) => claimPilot((p) => p.claimsResultCallback(m[1]!, b))],
  // Calendar publication (D-181, lib/editorial/publication-callbacks.ts): publish_flow's calendar mode claims an
  // attempt, publishes it and checks the live page. Each step checks eligibility again; publishing is idempotent.
  ["POST", /^\/editorial\/publications\/([^/]+)\/claim$/, async (m, b) => (await import("../editorial/publication-callbacks")).publicationClaimCallback(m[1]!, b)],
  ["POST", /^\/editorial\/publications\/([^/]+)\/publish$/, async (m, b) => (await import("../editorial/publication-callbacks")).publicationPublishCallback(m[1]!, b)],
  ["POST", /^\/editorial\/publications\/([^/]+)\/verify$/, async (m, b) => (await import("../editorial/publication-callbacks")).publicationVerifyCallback(m[1]!, b)],
  // SEO feedback loop (D-156, lib/editorial/feedback.ts): outcomes and training rows; store a trained topic model.
  ["POST", /^\/editorial\/feedback\/training$/, async (_m, b) => (await import("../editorial/feedback")).feedbackTrainingCallback(b)],
  ["POST", /^\/editorial\/feedback\/model$/, async (_m, b) => (await import("../editorial/feedback")).feedbackModelCallback(b)],
  // SEO strategy and content performance intelligence (D-182, lib/seo-intel/performance): data in, recommendations out.
  ["POST", /^\/performance\/audit\/data$/, async (_m, b) => (await import("../seo-intel/performance/callbacks")).auditDataCallback(b)],
  ["POST", /^\/performance\/audit$/, async (_m, b) => (await import("../seo-intel/performance/callbacks")).auditStoreCallback(b)],
  ["POST", /^\/performance\/strategy\/data$/, async (_m, b) => (await import("../seo-intel/performance/callbacks")).strategyDataCallback(b)],
  ["POST", /^\/performance\/strategy$/, async (_m, b) => (await import("../seo-intel/performance/callbacks")).strategyStoreCallback(b)],
  // Site backups (D-108, lib/backup/callbacks.ts): the backup flow queues a backup, follows it and reports it. This
  // server makes, verifies and stores the archive; the agent never sees what it holds.
  ["POST", /^\/backups\/start$/, async (_m, b) => (await import("../backup/callbacks")).backupStartCallback(b)],
  ["GET", /^\/backups\/runs\/([^/]+)$/, async (m) => (await import("../backup/callbacks")).backupRunCallback(m[1]!)],
  ["POST", /^\/backups\/notify$/, async (_m, b) => (await import("../backup/callbacks")).backupNotifyCallback(b)],
  // Run history (CrewAI console): whether the agent keeps model-call transcripts (seo-agent/app/run_history.py).
  ["GET", /^\/run-history\/settings$/, () => runHistoryCallbackSettings()],
  // v4 (CrewAI flows + MCP service layer); literal paths before the /drafts/{id} patterns
  ["POST", /^\/jobs\/run$/, (_m, b, _q, h) => v4.runJob(b, header(h, "x-flow-run-id"))],
  // D-171: the queue flows (seo-agent app/flows/queue.py) run the next due job of their kind.
  ["POST", /^\/queue\/([a-z_]+)\/next$/, async (m, _b, _q, h) => (await import("../queue-flows")).runNextQueueJob(m[1]!, header(h, "x-flow-run-id"))],
  ["GET", /^\/drafts\/open-articles$/, (_m, _b, q) => v4.openDraftArticles(q)],
  // The agent's sweep (app/runs.py reconcile_drafts): its drafts left "generating" with no run become generation_failed.
  ["POST", /^\/drafts\/reconcile$/, async (_m, b) => (await import("../seo-intel/stuck-drafts")).reconcileDraftsCallback(b)],
  // The content calendar for the admin MCP server (callbacks-calendar.ts): list, add an unscheduled topic, edit text.
  ["GET", /^\/mcp-calendar$/, async (_m, _b, q) => (await import("./callbacks-calendar")).mcpCalendarList(q)],
  ["GET", /^\/mcp-calendar\/inventory$/, async (_m, _b, q) => (await import("./callbacks-calendar")).mcpCalendarInventory(q)], // KAN-170: read only
  ["POST", /^\/mcp-calendar$/, async (_m, b) => (await import("./callbacks-calendar")).mcpCalendarAdd(b)],
  ["POST", /^\/mcp-calendar\/([^/]+)$/, async (m, b) => (await import("./callbacks-calendar")).mcpCalendarUpdate(m[1]!, b)],
  // The admin MCP server's content, CMS and user areas (callbacks-mcp.ts, D-210): each call names the OAuth grant
  // (X-MCP-Grant), whose scopes and admin are checked again here. Never publish, delete, users' emails or a setting saved.
  ["GET", /^\/mcp-content\/posts$/, async (_m, _b, q, h) => (await import("./callbacks-mcp")).mcpListPosts(q, h)],
  ["GET", /^\/mcp-content\/post$/, async (_m, _b, q, h) => (await import("./callbacks-mcp")).mcpGetPost(q, h)],
  ["POST", /^\/mcp-content\/posts\/([^/]+)\/metadata$/, async (m, b, _q, h) => (await import("./callbacks-mcp")).mcpUpdatePostMetadata(m[1]!, b, h)],
  ["POST", /^\/mcp-content\/posts\/([^/]+)\/draft-flags$/, async (m, b, _q, h) => (await import("./callbacks-mcp")).mcpMarkDraftFlagFixed(m[1]!, b, h)],
  ["POST", /^\/mcp-content\/calendar\/([^/]+)\/improve$/, async (m, b, _q, h) => (await import("./callbacks-mcp")).mcpImproveCalendarItem(m[1]!, b, h)],
  ["GET", /^\/mcp-cms\/backup$/, async (_m, _b, _q, h) => (await import("./callbacks-mcp")).mcpBackupStatus(h)],
  ["GET", /^\/mcp-cms\/backups$/, async (_m, _b, q, h) => (await import("./callbacks-mcp")).mcpListBackups(q, h)],
  ["POST", /^\/mcp-cms\/backups$/, async (_m, b, _q, h) => (await import("./callbacks-mcp")).mcpStartBackup(b, h)],
  ["GET", /^\/mcp-cms\/backups\/([0-9a-fA-F-]{36})$/, async (m, _b, _q, h) => (await import("./callbacks-mcp")).mcpGetBackup(m[1]!, h)],
  ["GET", /^\/mcp-cms\/settings$/, async (_m, _b, _q, h) => (await import("./callbacks-mcp")).mcpListSettingsGroups(h)],
  ["GET", /^\/mcp-cms\/settings\/([a-z_]+)$/, async (m, _b, _q, h) => (await import("./callbacks-mcp")).mcpGetSettings(m[1]!, h)],
  ["GET", /^\/mcp-cms\/media-jobs$/, async (_m, _b, q, h) => (await import("./callbacks-mcp")).mcpListMediaJobs(q, h)],
  ["POST", /^\/mcp-cms\/cache\/purge$/, async (_m, b, _q, h) => (await import("./callbacks-mcp")).mcpPurgeCache(b, h)],
  ["GET", /^\/mcp-users$/, async (_m, _b, q, h) => (await import("./callbacks-mcp")).mcpListUsers(q, h)],
  ["GET", /^\/review\/queue$/, (_m, _b, q) => v4.reviewQueueCb(q)],
  ["GET", /^\/drafts\/([^/]+)$/, (m) => v4.draftSummary(m[1]!)],
  ["GET", /^\/drafts\/([^/]+)\/diff$/, (m) => v4.draftDiff(m[1]!)],
  ["POST", /^\/drafts\/([^/]+)\/reject$/, (m, b) => v4.rejectDraftCb(m[1]!, b)],
  ["POST", /^\/drafts\/([^/]+)\/notes$/, (m, b) => v4.addNote(m[1]!, b)],
  ["GET", /^\/data\/([a-z-]+)$/, (m, _b, q) => v4.data(m[1]!, q)],
  ["GET", /^\/articles\/topics$/, () => v4.topics()],
  ["POST", /^\/reports\/generate$/, (_m, b) => v4.reportGenerate(b)],
  ["POST", /^\/reports\/([^/]+)\/narrative$/, (m, b) => v4.reportNarrative(m[1]!, b)],
  ["POST", /^\/reports\/([^/]+)\/pdf$/, (m, b) => v4.reportPdf(m[1]!, b)],
  ["POST", /^\/reports\/([^/]+)\/notify$/, (m) => v4.reportNotify(m[1]!)],
  // CrewAI console reports (D-102): the agent reads a report's data, returns the checked analysis and the PDF.
  ["POST", /^\/site-reports\/([^/]+)\/data$/, async (m) => (await import("../reports/callbacks")).siteReportData(m[1]!)],
  ["POST", /^\/site-reports\/([^/]+)\/analysis$/, async (m, b) => (await import("../reports/callbacks")).siteReportAnalysis(m[1]!, b)],
  ["POST", /^\/site-reports\/([^/]+)\/pdf$/, async (m, b) => (await import("../reports/callbacks")).siteReportPdf(m[1]!, b)],
  ["POST", /^\/site-reports\/([^/]+)\/notify$/, async (m) => (await import("../reports/callbacks")).siteReportNotify(m[1]!)],
  // Image and video generation (D-112, lib/media-gen/callbacks.ts): the Visual crew writes the prompt and judges the
  // results; this server calls LiteLLM's media API, checks and stores the files. The agent never holds a media key.
  ["POST", /^\/media-gen\/jobs$/, async (_m, b) => (await import("../media-gen/callbacks")).mediaCreateJob(b)],
  ["GET", /^\/media-gen\/jobs\/([^/]+)$/, async (m, _b, q) => (await import("../media-gen/callbacks")).agentJob(m[1]!, q.get("runId"))],
  ["POST", /^\/media-gen\/jobs\/([^/]+)\/progress$/, async (m, b) => (await import("../media-gen/callbacks")).mediaProgress(m[1]!, b)],
  ["POST", /^\/media-gen\/jobs\/([^/]+)\/generate$/, async (m, b) => (await import("../media-gen/callbacks")).mediaGenerate(m[1]!, b)],
  ["POST", /^\/media-gen\/jobs\/([^/]+)\/poll$/, async (m, b) => (await import("../media-gen/callbacks")).mediaPoll(m[1]!, b)],
  ["GET", /^\/media-gen\/outputs\/([^/]+)\/data$/, async (m, _b, q) => (await import("../media-gen/callbacks")).mediaOutputData(m[1]!, q)],
  ["POST", /^\/media-gen\/jobs\/([^/]+)\/complete$/, async (m, b) => (await import("../media-gen/callbacks")).mediaComplete(m[1]!, b)],
  ["POST", /^\/media-gen\/jobs\/([^/]+)\/fail$/, async (m, b) => (await import("../media-gen/callbacks")).mediaFail(m[1]!, b)],
  ["POST", /^\/ask-gaps\/cluster$/, () => v4.clusterGaps()],
  // v3
  ["POST", /^\/articles\/([^/]+)\/context$/, (m, b) => cb.articleContext(m[1]!, b)],
  ["POST", /^\/articles\/([^/]+)\/validate$/, (m, b) => cb.validate(m[1]!, b)],
  ["POST", /^\/articles\/([^/]+)\/links$/, (m, b) => cb.planArticleLinks(m[1]!, b)],
  ["GET", /^\/articles\/read$/, (_m, _b, q) => cb.readArticle(q.get("ref") ?? "")],
  ["GET", /^\/articles\/published$/, () => cb.publishedArticles()],
  ["POST", /^\/drafts\/([^/]+)\/save$/, (m, b) => cb.saveDraft(m[1]!, b)],
  ["POST", /^\/drafts\/([^/]+)\/media$/, (m, b) => cb.storeDraftMedia(m[1]!, b)],
  ["POST", /^\/drafts\/([^/]+)\/status$/, (m, b) => cb.setDraftStatus(m[1]!, b)],
  // Idempotency-Key = the approval id: a retried publish whose first attempt committed gets that result back (publish.ts).
  ["POST", /^\/drafts\/([^/]+)\/publish$/, (m, b, _q, h) => cb.publish(m[1]!, b, header(h, "idempotency-key"))],
  ["POST", /^\/drafts\/([^/]+)\/verify$/, (m, b) => cb.verify(m[1]!, b)],
  ["POST", /^\/drafts\/([^/]+)\/submit$/, (m) => cb.submit(m[1]!)],
  ["GET", /^\/gsc\/queries$/, (_m, _b, q) => cb.gscQueries(q)],
  // Phase 01 row 29 (G-PERF-4): internal_linking's queries for many articles in one call.
  ["POST", /^\/gsc\/queries\/articles$/, (_m, b) => cb.gscQueriesForArticles(b)],
  ["POST", /^\/fetch-docs$/, (_m, b) => cb.fetchDocs(b)],
  // KAN-133: a draft's links, checked with HEAD requests from the web app's guarded fetcher (never from the lab).
  ["POST", /^\/editorial\/link-check$/, (_m, b) => cb.draftLinkCheck(b)],
  ["POST", /^\/weekly\/candidates$/, (_m, b) => cb.weeklyCandidates(b)],
  ["GET", /^\/calendar\/([^/]+)\/brief$/, (m) => cb.calendarBrief(m[1]!)],
  // D-346: draft_topic_flow's section rewrite, checked against the post as it is now, then spliced into it.
  ["POST", /^\/calendar\/([^/]+)\/sections$/, (m, b) => cb.calendarSections(m[1]!, b)],
];

const PREFIX = "/internal/seo-agent";

/** A route pattern as a low-cardinality span name: /drafts/([^/]+)/save → /drafts/:id/save. */
/** Routes that read Idempotency-Key themselves (publish: the key must be the approval id, publish.ts). */
const OWN_IDEMPOTENCY = new Set(["/drafts/:id/publish"]);

export function routeName(re: RegExp): string {
  return re.source.replace(/^\^|\$$/g, "").replace(/\\\//g, "/").replace(/\(\[\^\/\]\+\)/g, ":id");
}

export function tokenOk(header: string | undefined, token: string | null): boolean {
  if (!token || token.length < 32 || !header?.startsWith("Bearer ")) return false;
  // Hash both sides first so the comparison is constant-time regardless of length.
  const a = createHash("sha256").update(header.slice(7)).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}

/** Route one request (also used directly by tests). */
export async function handleCallback(method: string, rawUrl: string, authorization: string | undefined, body: unknown, env: Record<string, string | undefined> = process.env, headers: CallbackHeaders = {}): Promise<CallbackResponse> {
  if (!tokenOk(authorization, callbackToken(env))) return { status: 401, body: { error: "unauthorized", code: "unauthorized" } };
  const url = new URL(rawUrl, "http://internal");
  if (!url.pathname.startsWith(PREFIX)) return { status: 404, body: { error: "not found", code: "not_found" } };
  const path = url.pathname.slice(PREFIX.length);
  // A path may have one route per method (GET and POST /mcp-calendar): 405 only when no route has both.
  let pathMatched = false;
  for (const [m, re, fn] of ROUTES) {
    const match = re.exec(path);
    if (!match) continue;
    pathMatched = true;
    if (m !== method) continue;
    // The agent sends traceparent (seo-agent app/webapp.py): this callback becomes a span of the flow run's trace.
    const parent = propagation.extract(context.active(), headers);
    const route = routeName(re);
    const run = async (): Promise<CallbackResponse> => {
      try {
        // KAN-205: with lineage export on, the agent's baggage (article, revision, run, stage, attempt ids) goes on the span.
        const lineage = lineageExportEnabled(env) ? parseLineageBaggage(header(headers, "baggage")) : null;
        const attrs = { "http.request.method": method, "http.route": `${PREFIX}${route}`, ...(lineage ? lineageAttributes(lineage) : {}) };
        const out = await context.with(parent, () => withSpan(`seo-agent.callback ${method} ${route}`, attrs, () => fn(match, body, url.searchParams, headers)));
        return { status: 200, body: out };
      } catch (e) {
        if (e instanceof cb.CallbackError) return { status: e.status, body: { error: e.message, code: e.code } };
        if (e instanceof DraftError) return { status: e.status, body: { error: e.message, code: e.status === 403 ? "approval_required" : "draft" } };
        log.error("seo agent callback failed", { err: e, operation: "seo_agent_callback", route: re.source.slice(0, 60) });
        return { status: 500, body: { error: "internal error", code: "internal" } };
      }
    };
    // D-184: a request with an Idempotency-Key is done once per route and key (lib/seo-agent/idempotency.ts). The
    // publish callback reads its own key (the approval id) and is left to it.
    const key = header(headers, "idempotency-key");
    if (key === undefined || OWN_IDEMPOTENCY.has(route)) return run();
    const once = await import("./idempotency");
    if (!once.validKey(key)) return { status: 400, body: { error: "Idempotency-Key must be 1 to 200 visible ASCII characters.", code: "invalid" } };
    const { getDb } = await import("@/db");
    const answer = await once.onceFor(await getDb(), { route: `${method} ${route}`, key, hash: once.requestHash(method, path, body), runId: header(headers, "x-flow-run-id") ?? null }, run);
    return { status: answer.status, body: answer.body };
  }
  if (pathMatched) return { status: 405, body: { error: "method not allowed", code: "method" } };
  return { status: 404, body: { error: "not found", code: "not_found" } };
}

const MAX_BODY = 1_000_000;
/** Report PDFs, news cover uploads and Lab captures (base64) are the large bodies. */
const maxBody = (url: string | undefined) => (/^\/internal\/seo-agent\/lab\/(experiments\/[a-z0-9-]{3,48}\/media|media\/brand)$/.test((url ?? "").split("?")[0]!) ? 31_000_000 : /^\/internal\/seo-agent\/((site-)?reports\/[^/]+\/pdf|news\/media)$/.test((url ?? "").split("?")[0]!) ? 17_000_000 : MAX_BODY);

/** Start the listener once per process (instrumentation.ts). Returns the port, or null when off. */
export async function startCallbackServer(env: Record<string, string | undefined> = process.env): Promise<number | null> {
  const port = callbackPort(env);
  if (!port) return null;
  // No token: no agent is set up to call back (it is optional), so there is nothing to warn about.
  if (!callbackToken(env)) return null;
  if (callbackToken(env)!.length < 32) {
    log.warn("seo agent callback listener not started: SEO_AGENT_CALLBACK_TOKEN is shorter than 32 characters", { event: "seo_agent_callback_off" });
    return null;
  }
  const g = globalThis as unknown as { __seoAgentCallback?: boolean };
  if (g.__seoAgentCallback) return port;
  g.__seoAgentCallback = true;
  const http = await import("node:http");
  const server = http.createServer((req, res) => {
    const send = (r: CallbackResponse) => res.writeHead(r.status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(r.body));
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBody(req.url)) {
        send({ status: 413, body: { error: "too large" } });
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      let body: unknown = undefined;
      if (chunks.length) {
        if (!(req.headers["content-type"] ?? "").includes("application/json")) return send({ status: 415, body: { error: "send JSON" } });
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return send({ status: 400, body: { error: "invalid JSON" } });
        }
      }
      handleCallback(req.method ?? "GET", req.url ?? "/", req.headers.authorization, body, env, req.headers).then(send, () => send({ status: 500, body: { error: "internal error" } }));
    });
  });
  server.requestTimeout = 120_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => resolve());
  });
  server.unref();
  return port;
}
