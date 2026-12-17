/**
 * The SEO agent's flows as the CrewAI console shows them: a readable name, a group, one line on what each does, and
 * whether a run can be started again from the console. Pure and client-safe.
 *
 * The flows themselves are code in the SEO agent (seo-agent/app/flows/__init__.py SPECS). Since migration 0041 (D-100)
 * the lists, names, descriptions and categories admins see come from the catalogue (lib/crewai/catalog.ts, crewai_flows),
 * which the agent's GET /flows fills; this list is the fallback for run pages of flows the catalogue does not list (the
 * runners) and for the start rules of an older agent.
 *
 * Re-run (`rerun`):
 * - "yes": the console starts the flow again with the same inputs (or edited ones), as a manual run.
 * - "review": drafting flows; their draft is regenerated from the review queue, which keeps one open draft per article.
 * - "approval": publish_flow starts only from a human approval in the review UI (the agent refuses anything else).
 * (D-190: "cron" and "news" were for news_dispatch_flow and the per-story news flows, removed in migration 0054; their old
 * runs fall back to "no", like any flow this list does not name.)
 */

export type FlowGroup = "Content" | "Insights" | "Data sync" | "Promotion" | "Content flows" | "Maintenance" | "Custom" | "Other";
export type Rerun = "yes" | "review" | "approval" | "no";
export type FlowInfo = { name: string; label: string; group: FlowGroup; description: string; rerun: Rerun };

const F = (name: string, label: string, group: FlowGroup, rerun: Rerun, description: string): FlowInfo => ({ name, label, group, rerun, description });

export const FLOWS: FlowInfo[] = [
  F("content_research_agent_flow", "Content research", "Content", "review", "The Editorial Researcher researches a calendar topic before it is written, through the site's own articles, the Hybrid RAG service, stored search data and reliable external sources, and stores a research brief: verified findings, claims with their sources, conflicts, gaps, a suggested outline and internal links. It writes no article. Every calendar draft, Improve and Regenerate starts here; Draft topic follows it."),
  F("draft_topic_flow", "Draft topic", "Content", "review", "The Content Writer writes a calendar article from its research brief only: title, SEO title, meta description, slug, keywords, excerpt, body, Open Graph text and source references, in the item's format (tutorial, troubleshooting guide, comparison and so on), checked for unsupported claims and filler and its marked commands run in the lab before it is saved into the item's draft post (a command that fails keeps the item from being scheduled). Rewrite sections runs it for only the sections an editor picked, leaving the rest of the post as it is. It never publishes or approves. Add images to draft follows a full draft."),
  F("add_images_to_draft_flow", "Add images to draft", "Content", "review", "Plans and makes a drafted article's images with the site's image generation (cover, technical diagrams drawn from the article's text, section illustrations) and records each one's alt text, caption, credit, size and how it was made. It never publishes or schedules."),
  F("image_generation_flow", "Image generation", "Content", "yes", "The Visual crew plans an image, writes the model prompt, generates it through LiteLLM, reviews it, writes its title, alt text and tags, and saves it to the media library (Media → Generate)."),
  F("video_generation_flow", "Video generation", "Content", "yes", "The Visual crew writes the prompt for a short clip, has it generated through LiteLLM and saves it to the media library."),
  F("optimize_article_flow", "Optimize article", "Content", "review", "The Optimization crew turns recommendations into a change set for a published article; the draft waits for review."),
  F("publish_flow", "Publish", "Content", "approval", "Publishes an approved draft, verifies it live and submits it to search engines; the publish queues the post's Hybrid RAG sync. Starts only from an approval."),
  F("weekly_recommendations_flow", "Weekly recommendations", "Content", "yes", "Picks this week's articles to improve and starts an Optimize article run for each."),
  F("internal_linking_flow", "Internal linking", "Content", "yes", "Plans internal links between related articles."),
  F("report_flow", "Report", "Insights", "yes", "The Report crew writes the weekly or monthly briefing, checks its numbers, renders the PDF and emails it."),
  F("tech_audit_flow", "Technical audit", "Insights", "yes", "Crawls the site and records technical SEO issues."),
  F("ask_gaps_flow", "Ask the Blog gaps", "Insights", "yes", "Groups questions Ask the Blog could not answer into article ideas."),
  F("gsc_sync_flow", "Search Console sync", "Data sync", "yes", "Imports Google Search Console data."),
  F("ga4_sync_flow", "GA4 sync", "Data sync", "yes", "Imports Google Analytics 4 data."),
  // The SEO jobs' flows (D-170, seo-agent/app/flows/jobs.py): each asks the web app to run one job, passes on its log
  // lines and result, and calls no model itself.
  F("recommendations_flow", "Recommendations", "Insights", "yes", "Runs the SEO recommendation rules on the latest Search Console, GA4 and audit data (with a model's suggestions only when that is switched on in SEO settings). No drafts."),
  F("keywords_refresh_flow", "Keyword refresh", "Data sync", "yes", "After the daily Search Console sync: groups the queries into clusters, classifies new queries' intent and checks the tracked keywords for alerts."),
  F("outcomes_flow", "Outcomes", "Insights", "yes", "Measures what applied recommendations, published drafts and editorial calendar articles achieved in Search Console and GA4."),
  F("content_maintenance_flow", "Content maintenance", "Maintenance", "yes", "Rebuilds each published article's dependency inventory, checks registries for new releases, flags outdated, deprecated or broken examples, and sends Lab-tested corrections to editorial review (never edits a published article)."),
  F("retention_flow", "Data retention", "Maintenance", "yes", "Deletes SEO data, job history and CrewAI run history older than the retention settings."),
  F("drafts_digest_flow", "Drafts digest", "Content", "yes", "Emails the weekly digest of drafts waiting for review to its recipients."),
  F("auto_links_flow", "Automatic internal links", "Content", "yes", "Adds the internal links the rules in SEO settings allow to published articles."),
  F("link_check_flow", "Broken link check", "Insights", "yes", "Checks the links in published articles and records the broken ones."),
  F("dataforseo_keywords_flow", "Keyword volume and difficulty", "Data sync", "yes", "Buys search volume, keyword difficulty, CPC and intent from DataForSEO for the queries whose metrics are stale, within the monthly cap."),
  F("serp_ranks_flow", "Live Google ranks", "Data sync", "yes", "Checks the live Google position of every tracked keyword through DataForSEO, within the monthly cap."),
  F("backlinks_flow", "Backlinks", "Data sync", "yes", "Takes a snapshot of the site's referring domains from DataForSEO's Backlinks API, within the monthly cap."),
  F("ai_visibility_flow", "AI visibility", "Insights", "yes", "Asks AI assistants the tracked prompts and records whether the site is cited, within the monthly cap. The web app calls the models."),
  // The queue flows (D-171, seo-agent/app/flows/queue.py): each runs the queued jobs of one kind, one at a time, until
  // none is due; the web app does each job and returns its log lines. Started by the web worker when a job is due.
  F("search_submission_flow", "Search engine submission", "Maintenance", "yes", "Sends changed posts to search engines (IndexNow, the Google sitemap, URL inspection) from the queue, one batch at a time."),
  F("rag_sync_flow", "Hybrid RAG sync", "Maintenance", "yes", "Sends each post that was published or changed to the shared Hybrid RAG service (moks-rag, collection cms_content), and removes unpublished ones, from the queue."),
  F("report_data_flow", "Report data", "Insights", "yes", "Builds the data of each queued report, stores it and starts the Report flow that writes it."),
  F("report_email_flow", "Report e-mail", "Insights", "yes", "Sends the queued report e-mails."),
  F("alt_text_flow", "AI alt text", "Content", "yes", "Writes alt text for the queued batches of media library images (the web app calls the vision model)."),
  F("content_export_flow", "Content export", "Maintenance", "yes", "Builds each queued content export with its media files and stores the archive."),
  F("seo_backfill_flow", "SEO backfill", "Data sync", "yes", "Runs the queued Search Console and GA4 backfill slices (each slice queues the next), and any SEO job queued while the agent was off."),
  F("seo_intel_sync_flow", "SEO knowledge sync", "Data sync", "yes", "Sends the keyword clusters and Search Console performance to the shared knowledge base (moks-rag, collection seo_intel) the agents ground new articles in."),
  F("promotion_flow", "Promotion", "Promotion", "yes", "The Promotion crew scores where to share new articles and drafts the posts."),
  F("content_ideas_flow", "Content ideas", "Promotion", "yes", "Turns community and search signals into article ideas for the calendar."),
  F("custom_flow", "Custom flow", "Custom", "yes", "Runs a flow you made from crews (Flows → Custom flows): its custom crews, conditions and drafts for review. It never publishes."),
  F("news_job_flow", "News discovery flow", "Content flows", "yes", "Finds trending news topics from configured sources and adds them to the Editorial Calendar with a schedule, where they are researched and written (Content research, Draft topic, Add images to draft)."),
  F("news_ingest_flow", "Content ingest", "Content flows", "yes", "Fetches and stores items from the content sources."),
  F("news_train_flow", "News topic training", "Content flows", "yes", "Retrains the topic classifier news ingest uses to file stories under the content topics (and the ranker once there are enough review decisions). A new model serves only when it scores better. Editorial → Editorial Settings → Content Types → Topic categories → Retrain now starts it; Bootstrap labels with Claude first labels up to 1,000 items."),
  F("reindex_flow", "Reindex", "Maintenance", "yes", "The article index's full rebuild, the same as Hybrid RAG reindex: sends every published post to moks-rag one at a time and removes every other post (only the articles named, when given). The site's weekly index pipeline and the Reindex button start it."),
  F("rag_reindex_flow", "Hybrid RAG reindex", "Maintenance", "yes", "Sends every published post to the shared Hybrid RAG service (moks-rag, collection cms_content) one at a time and removes every other post from it, saying what happened to each. Settings → AI & SEO → Hybrid RAG → Reindex all posts starts it."),
  F("find_content_topics_flow", "Find content topics", "Content", "yes", "Runs every hour and asks each topic source only when it is due (its interval in Topic discovery; a back-off after failures): X trends and searches, DataForSEO keyword ideas for your seed keywords, the content sources' stories (RSS and news), Search Console gaps and content ideas. Normalizes them, drops repeats of topics it already has and of articles published or scheduled, and stores only new topics with their sources, times and signals. A failing source never stops the others. Then the Editorial Strategist validates the new topics in the same run (up to 30): valid ones wait for a date, invalid ones go to the Calendar's Invalid topics list; any it leaves are validated by Validate calendar topics. Nothing is ranked, scheduled or written. Editorial → Editorial Settings → Discovery → Topic Discovery holds its settings."),
  F("reverify_published_flow", "Re-verify published posts", "Content", "yes", "Runs again, in the lab, the commands of a published post that passed the lab before, one post at a time: every hour it asks whether the next post is due (each post once a week, spread across the week) and takes any post a person asked to re-verify first. A command that now fails flags the post in the Calendar's Needs attention; the live post is never changed. No model is called."),
  F("validate_calendar_topic_flow", "Validate calendar topics", "Content", "yes", "The Editorial Strategist (model cms-primary; skills content-research and seo-content-optimization) validates new topics: relevance, freshness, search intent, SEO opportunity, originality, plausibility and overlap with your articles. It keeps the original title and description and adds an improved title, description, angle, audience, keywords, a score, an explanation and its evidence. Each topic becomes valid, invalid (rejected, or a Content audit suggestion when an article should answer it), held or failed. Runs your Validate or Revalidate, and validates whatever a discovery run left (discovery validates what it finds itself). Nothing is scheduled or written."),
  F("schedule_topic_flow", "Schedule topics", "Content", "yes", "Ranks the valid topics with fixed weights (SEO opportunity 25 %, trending potential 20 %, audience relevance 20 %, freshness 15 %, search intent 10 %, editorial priority 10 %), with freshness decay and a penalty for duplicates, and gives the best ones (at most five a run, or all valid topics when Topic ranking says so) calendar dates under your publishing settings. Every topic gets its score and explanation; the rest stay valid for the next run. Nothing is written or published."),
  F("editorial_feedback_flow", "SEO feedback", "Content", "yes", "Measures every published calendar article in Search Console and GA4 at 7, 28 and 56 days, then trains the topic model on what was predicted at selection against what the articles achieved. The model is activated only when it ranks held-out articles better than the fixed ranking weights; it is reported, and scheduling always uses the fixed weights. Editorial → Results."),
  F("visual_auditor_flow", "Visual audit", "Content", "no", "The Visual Auditor (cms-vision, with the image-seo and technical-diagram-review skills) looks at every image file of a draft: relevance to the article and its section, accuracy, alt text, caption, sharpness, crop, shape, legibility and, for diagrams, whether they say what the article says. It reports per image; it never changes an image or a post. Started by a quality check run (a Calendar row's Pipeline → Quality report); Check again there starts a new one."),
  F("editorial_quality_flow", "Editorial quality review", "Content", "no", "The Editorial Quality Reviewer reads a draft against its research facts, sources and the style guide: unsupported claims, technical accuracy, search intent, relevance, completeness and originality, with a verdict. It reports; it never edits. Started by a quality check run (a Calendar row's Pipeline → Quality report); Check again there starts a new one."),
  F("claim_verification_flow", "Claim verification pilot", "Content", "no", "Checks the claims of a draft an editor opted into the claim verification pilot against the knowledge base, through moks-rag's claim verifier, and reports each claim's verdict (supported, contradicted or insufficient evidence) with its evidence to the draft's review page, bound to the revision it checked. It never edits, approves or publishes; while a draft is in the pilot it is not published. Started from the draft's review page (Opt in, Verify again); off unless Claim verification pilot is on (KAN-238)."),
  F("seo_strategist_flow", "SEO strategy", "Insights", "yes", "The SEO Strategist recommends new topics and changes to existing articles from Search Console, GA4, DataForSEO and the published content, each with its evidence (actual, estimate or missing) and the data's freshness. Recommendations wait for you in SEO → Recommendations; nothing on the site is changed."),
  F("content_performance_audit_flow", "Content performance audit", "Insights", "yes", "Measures every published article over 7, 30, 60 or 90 days against the period before, labels each one (high or low performing, declining, low CTR, decay, outdated references, intent mismatch) and analyses the ones that need a closer look. Recommendations wait for you in SEO → Recommendations; nothing on the site is changed."),
  F("x_topic_spikes_flow", "X topic spikes", "Data sync", "yes", "Counts daily posts on X for each configured topic (X API v2), logs every topic's counts and baseline, and adds unscheduled editorial calendar ideas when a topic spikes. Editorial → Editorial Settings → Discovery → Topic Discovery → X topic spikes starts it."),
  F("backup_flow", "Website backup", "Maintenance", "yes", "Has the web app make a complete backup of the site (every database table, every file in the bucket, configuration, a signed manifest and checksums), follows it until it is verified, and reports the archive, its size and where it is stored (Admin → Backups). The web app builds and checks the archive; no model is called."),
  F("seo_ml_flow", "ML models", "Maintenance", "yes", "Retrains the SEO models (decay, query clusters, intent, priority, related articles)."),
  F("crew_test_flow", "Crew test run", "Maintenance", "yes", "Runs one crew with edited prompts on the inputs of an earlier run (Crews → Test run, like Jenkins Replay). Saves nothing."),
  F("skill_test_flow", "Skill test run", "Maintenance", "yes", "Runs one agent once with one registry skill added for that run only, on an input typed on the Skills page (Skills → Test). Saves nothing."),
];

/**
 * Flows that tick on a short fixed schedule to keep gauges current, not work anyone asked for: the console's totals
 * (runs, success rate, run time, cost, runs per day) leave them out, so a tick every 15 minutes (~96 runs a day, each
 * a fraction of a second) does not drown the real runs. They are still listed under Flows, in Flow runs and in
 * Recent failures.
 */
/** Historical housekeeping flow runs excluded from 7-day KPI totals and reports. news_dispatch_flow no longer exists
 * (migration 0054), but its runs are still in seo_flow_runs: the name stays so they keep out of the totals. */
export const BACKGROUND_FLOWS: readonly string[] = ["news_dispatch_flow"];

/**
 * Flows the SEO agent no longer has, whose runs are still in seo_flow_runs: their runs keep a readable name and open
 * as history, and can never be started again (D-197: new_article_flow and the Editorial crew were retired; research
 * first is the only drafting path).
 */
export const RETIRED_FLOWS: Readonly<Record<string, { label: string; description: string; retired: string }>> = {
  new_article_flow: {
    label: "New article (retired)",
    description: "Retired in D-197. The Editorial crew researched, wrote, reviewed and edited a new article from a calendar item. Calendar drafts, Improve and Regenerate now run Content research, then Draft topic.",
    retired: "D-197",
  },
};

/** The crew a flow runs, for "Replay with edited prompts" (moks-seo-agent crews' CrewDef.replay). */
export const CREW_OF_FLOW: Record<string, string> = {
  optimize_article_flow: "optimization",
  report_flow: "report",
  promotion_flow: "promotion",
  content_ideas_flow: "promotion",
};

/** Flows a schedule may start: seo-agent/app/flows/__init__.py CRON_FLOWS (the agent refuses any other; seo-agent/tests/test_console.py keeps the two equal). */
export const SCHEDULABLE_FLOWS: readonly string[] = [
  "custom_flow",
  "gsc_sync_flow",
  "ga4_sync_flow",
  "tech_audit_flow",
  "recommendations_flow",
  "keywords_refresh_flow",
  "outcomes_flow",
  "retention_flow",
  "content_maintenance_flow",
  "drafts_digest_flow",
  "auto_links_flow",
  "link_check_flow",
  "dataforseo_keywords_flow",
  "serp_ranks_flow",
  "backlinks_flow",
  "ai_visibility_flow",
  "search_submission_flow",
  "rag_sync_flow",
  "report_data_flow",
  "report_email_flow",
  "alt_text_flow",
  "content_export_flow",
  "seo_backfill_flow",
  "weekly_recommendations_flow",
  "internal_linking_flow",
  "reindex_flow",
  "ask_gaps_flow",
  "report_flow",
  "seo_ml_flow",
  "seo_intel_sync_flow",
  "rag_reindex_flow",
  "x_topic_spikes_flow",
  "backup_flow",
  "promotion_flow",
  "content_ideas_flow",
  "find_content_topics_flow",
  "reverify_published_flow",
  "validate_calendar_topic_flow",
  "schedule_topic_flow",
  "editorial_feedback_flow",
  "seo_strategist_flow",
  "content_performance_audit_flow",
  "news_train_flow",
  "image_generation_flow",
  "video_generation_flow",
];

const BY_NAME = new Map(FLOWS.map((f) => [f.name, f]));

export function flowInfo(name: string): FlowInfo {
  const retired = RETIRED_FLOWS[name];
  if (retired) return { name, label: retired.label, group: "Content", rerun: "no", description: retired.description };
  return BY_NAME.get(name) ?? { name, label: name.replace(/_flow$/, "").replace(/_/g, " "), group: "Other", rerun: "no", description: "" };
}

export const flowLabel = (name: string) => flowInfo(name).label;

/** Test runs start from their own page, with their own inputs, never from a flow's Run with parameters. */
export const TEST_FLOWS: Readonly<Record<string, string>> = {
  crew_test_flow: "Start a crew test run from Crews → Test run.",
  skill_test_flow: "Start a skill test run from Skills → Test.",
};

/** Why a run of this flow cannot be started from the console (null: it can). */
export function rerunBlocked(name: string): string | null {
  if (RETIRED_FLOWS[name]) return `This flow was retired (${RETIRED_FLOWS[name]!.retired}); its runs are kept as history. Improve or regenerate the draft from the editorial calendar or the review queue instead.`;
  switch (flowInfo(name).rerun) {
    case "yes":
      return null;
    case "review":
      return "Drafting runs are regenerated from the review queue, which keeps one open draft per article.";
    case "approval":
      return "Publish runs start only from an approval in the review queue.";
    default:
      return "This flow is not known to this version of the console.";
  }
}

// D-176: "retrying" (waiting for its next attempt) and "timed_out" (its time limit) come from the workflow engine.
export const RUN_STATUSES = ["queued", "running", "retrying", "succeeded", "failed", "timed_out", "cancelled", "paused_budget"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
/** Not ended yet: waiting for a pod, running, or waiting to retry. One per flow + target; Cancel stops each. */
export const ACTIVE_STATUSES: readonly string[] = ["queued", "running", "retrying"];
/** Ended without succeeding. */
export const FAILED_STATUSES: readonly string[] = ["failed", "timed_out"];
export const TRIGGERS = ["cron", "manual", "approval", "flow", "mcp", "event"] as const;

export const TRIGGER_LABELS: Record<string, string> = { cron: "Schedule", manual: "Manual", approval: "Approval", flow: "Another flow", mcp: "MCP client", event: "After another run" };
export const STATUS_LABELS: Record<string, string> = { queued: "Queued", running: "In progress", retrying: "Waiting to retry", succeeded: "Success", failed: "Failure", timed_out: "Timed out", cancelled: "Cancelled", paused_budget: "Paused: budget" };
