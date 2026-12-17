"""The flow catalogue (docs/seo/FLOWS.md) and who may start what.

- `SPECS`: every flow, its strict input model, and its lock target (one active run per flow + target).
- `publish_flow` is started only by a human approval (`triggered_by="approval"`, set solely by the review decision
  endpoint). The runner refuses it for every other trigger: the generic kickoff API, CronJobs, child runs of other
  flows and MCP (`check_kickoff`).
- `MCP_KICKOFF_ALLOWLIST`: what the admin MCP `kickoff_flow` tool may start. Never publish_flow.
- `CRON_FLOWS`: what a schedule may start (app/schedules.py, the CrewAI console's Schedules).
- `crew_test_flow`: the console's Test run of a crew configuration (app/flows/crew_test.py); started by an admin only.
- `skill_test_flow`: the Skills page's Test of one registry skill on one agent (app/flows/skill_test.py); an admin only.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from .. import metrics
from ..runs import FlowSpec, RunError
from ..state import (
    BackupInput,
    ContentResearchInput,
    DraftTopicInput,
    JobInput,
    LinkingInput,
    MediaInput,
    MlInput,
    NoInput,
    OptimizeInput,
    PromotionInput,
    PublishInput,
    QueueInput,
    RagReindexInput,
    ReindexInput,
    ReportInput,
    ResearchDraftInput,
    SeoIntelSyncInput,
    WeeklyInput,
    XTopicSpikesInput,
)
from .backup import BackupFlow
from .claim_verification import ClaimVerificationFlow, ClaimVerificationInput
from .claim_verification import lock_target as _claims
from .content_research import ContentResearchFlow
from .crew_test import CrewTestFlow, CrewTestInput
from .custom import CustomFlow, CustomFlowInput
from .draft_images import DraftImagesFlow
from .draft_topic import DraftTopicFlow
from .editorial_feedback import EditorialFeedbackFlow, EditorialFeedbackInput
from .find_content_topics import FindContentTopicsFlow, FindContentTopicsInput
from .jobs import JOB_FLOW_CLASSES, Ga4SyncFlow, GscSyncFlow, TechAuditFlow
from .maintenance import AskGapsFlow, InternalLinkingFlow
from .media import ImageGenerationFlow, VideoGenerationFlow
from .ml import SeoMlFlow
from .news import (
    NEWS_INPUTS,
    NewsIngestFlow,
    NewsJobFlow,
    NewsTrainFlow,
)
from .optimize_article import OptimizeArticleFlow
from .performance_audit import ContentPerformanceAuditFlow, PerformanceAuditInput
from .promotion import ContentIdeasFlow, PromotionFlow
from .publish import PublishFlow
from .quality import EditorialQualityFlow, QualityInput, VisualAuditorFlow
from .quality import lock_editorial as _quality_editorial
from .quality import lock_visual as _quality_visual
from .queue import QUEUE_FLOW_CLASSES
from .rag_reindex import RagReindexFlow, ReindexFlow
from .report import ReportFlow
from .reverify import ReverifyInput, ReverifyPublishedFlow
from .schedule_topic import ScheduleTopicFlow, ScheduleTopicInput
from .seo_intel import SeoIntelSyncFlow
from .seo_strategy import SeoStrategistFlow, SeoStrategyInput
from .skill_test import SkillTestFlow, SkillTestInput
from .validate_calendar_topic import ValidateCalendarTopicFlow, ValidateCalendarTopicInput
from .validate_calendar_topic import lock_target as _topics
from .weekly import WeeklyRecommendationsFlow
from .x_topic_spikes import XTopicSpikesFlow


def _site(_i: dict[str, Any]) -> str:
    return "site"


def _draft(i: dict[str, Any]) -> str:
    return str(i["draft_id"])


def _publish_target(i: dict[str, Any]) -> str:
    """publish_flow's target: the draft, or the calendar publication attempt (one active run per attempt)."""
    return f"publication:{i['publication_id']}" if i.get("publication_id") else str(i["draft_id"])


def _publish_admits(inputs: dict[str, Any], triggered_by: str) -> None:
    """A calendar publication attempt (publication_id) runs only from the publication tick, and the tick starts only
    that: an approval never publishes a calendar attempt, and the tick never publishes a reviewed draft."""
    if bool(inputs.get("publication_id")) != (triggered_by == "publication"):
        raise RunError(403, "a calendar publication attempt starts only from the editorial publication tick, and the tick starts nothing else")


def _draft_of(i: dict[str, Any]) -> str | None:
    return str(i["draft_id"]) if i.get("draft_id") else None


def _media(i: dict[str, Any]) -> str:
    """One run per job; a run started without one, per identical request (so a double click is one run)."""
    if i.get("job_id"):
        return f"job:{i['job_id']}"
    return "request:" + hashlib.sha256(json.dumps(i, sort_keys=True, default=str).encode()).hexdigest()[:24]


SPECS: dict[str, FlowSpec] = {
    "gsc_sync_flow": FlowSpec("gsc_sync_flow", GscSyncFlow.create, JobInput, _site),
    "ga4_sync_flow": FlowSpec("ga4_sync_flow", Ga4SyncFlow.create, JobInput, _site),
    "tech_audit_flow": FlowSpec("tech_audit_flow", TechAuditFlow.create, JobInput, _site),
    # D-170: every other SEO job as its own flow (app/flows/jobs.py), one run at a time per job. The web app starts
    # them (its scheduler, from SEO settings, with the slot as idempotency key; Run now buttons).
    **{name: FlowSpec(name, cls.create, JobInput, _site) for name, (cls, _job) in JOB_FLOW_CLASSES.items() if name not in ("gsc_sync_flow", "ga4_sync_flow", "tech_audit_flow")},
    # D-171: the web app's queued work, one flow per kind (app/flows/queue.py), one run at a time per kind. The web
    # worker starts one when a job of its kind is due; the run drains the kind.
    **{name: FlowSpec(name, cls.create, QueueInput, _site) for name, (cls, _kind) in QUEUE_FLOW_CLASSES.items()},
    "weekly_recommendations_flow": FlowSpec("weekly_recommendations_flow", WeeklyRecommendationsFlow.create, WeeklyInput, _site),
    "optimize_article_flow": FlowSpec("optimize_article_flow", OptimizeArticleFlow.create, OptimizeInput, _draft, _draft_of),
    "internal_linking_flow": FlowSpec("internal_linking_flow", InternalLinkingFlow.create, LinkingInput, _site),
    # Research-first drafting (D-179): research → draft → images for one calendar draft, one run of each per draft.
    "content_research_agent_flow": FlowSpec("content_research_agent_flow", ContentResearchFlow.create, ContentResearchInput, _draft, _draft_of),
    "draft_topic_flow": FlowSpec("draft_topic_flow", DraftTopicFlow.create, DraftTopicInput, _draft, _draft_of),
    "add_images_to_draft_flow": FlowSpec("add_images_to_draft_flow", DraftImagesFlow.create, ResearchDraftInput, _draft, _draft_of),
    "publish_flow": FlowSpec("publish_flow", PublishFlow.create, PublishInput, _publish_target, _draft_of, _publish_admits),
    "reindex_flow": FlowSpec("reindex_flow", ReindexFlow.create, ReindexInput, _site),
    "ask_gaps_flow": FlowSpec("ask_gaps_flow", AskGapsFlow.create, NoInput, _site),
    # One run per console report (its id) or per briefing period, at a time.
    "report_flow": FlowSpec("report_flow", ReportFlow.create, ReportInput, lambda i: str(i.get("report_id") or i.get("period", "weekly"))),
    # v5 SEO-side ML (docs/seo/ML.md): one run at a time, site-wide.
    "seo_ml_flow": FlowSpec("seo_ml_flow", SeoMlFlow.create, MlInput, _site),
    # The shared moks-rag service's seo_intel collection (app/seo_intel.py): one run at a time.
    "seo_intel_sync_flow": FlowSpec("seo_intel_sync_flow", SeoIntelSyncFlow.create, SeoIntelSyncInput, _site),
    # The web app's posts in moks-rag's cms_content (D-107, app/flows/rag_reindex.py): one run at a time.
    "rag_reindex_flow": FlowSpec("rag_reindex_flow", RagReindexFlow.create, RagReindexInput, _site),
    # X topic spikes (D-140, app/flows/x_topic_spikes.py): daily post counts from X API; one run at a time.
    "x_topic_spikes_flow": FlowSpec("x_topic_spikes_flow", XTopicSpikesFlow.create, XTopicSpikesInput, _site),
    # Site backups (D-108, app/flows/backup.py): the web app makes the backup; one run at a time.
    "backup_flow": FlowSpec("backup_flow", BackupFlow.create, BackupInput, _site),
    # Images and video (D-112, app/flows/media.py): the Visual crew; the web app holds the job and calls LiteLLM.
    "image_generation_flow": FlowSpec("image_generation_flow", ImageGenerationFlow.create, MediaInput, _media),
    "video_generation_flow": FlowSpec("video_generation_flow", VideoGenerationFlow.create, MediaInput, _media),
    # Promotion (docs/seo/PROMOTION.md): one run per article (or one site-wide run); ideas are site-wide.
    "promotion_flow": FlowSpec("promotion_flow", PromotionFlow.create, PromotionInput, lambda i: str(i.get("article_id") or "site")),
    "content_ideas_flow": FlowSpec("content_ideas_flow", ContentIdeasFlow.create, NoInput, _site),
    # D-178: topic discovery (every hour, per-source rate limits), validation (the Editorial Strategist) and scheduling
    # (deterministic ranking, at most five a run). One discovery and one scheduling run at a time; validation: one queue
    # run, and a person's Validate of some topics beside it (claims keep topics apart).
    "find_content_topics_flow": FlowSpec("find_content_topics_flow", FindContentTopicsFlow.create, FindContentTopicsInput, _site),
    # D-291 (KAN-131): weekly lab re-verification of published posts, one post at a time; one run at a time, site-wide.
    "reverify_published_flow": FlowSpec("reverify_published_flow", ReverifyPublishedFlow.create, ReverifyInput, _site),
    "validate_calendar_topic_flow": FlowSpec("validate_calendar_topic_flow", ValidateCalendarTopicFlow.create, ValidateCalendarTopicInput, _topics),
    "schedule_topic_flow": FlowSpec("schedule_topic_flow", ScheduleTopicFlow.create, ScheduleTopicInput, _topics),  # KAN-117: per topic set, as validation
    # Article quality validation (D-180, app/flows/quality.py): the Visual Auditor and the Editorial Quality Reviewer of
    # one quality check run, started by the web app; one run of each per check run. They report; they never edit.
    "visual_auditor_flow": FlowSpec("visual_auditor_flow", VisualAuditorFlow.create, QualityInput, _quality_visual),
    "editorial_quality_flow": FlowSpec("editorial_quality_flow", EditorialQualityFlow.create, QualityInput, _quality_editorial),
    # KAN-238: the claim-verification pilot, an editor's Opt in / Verify again on a draft's review page; one run per draft.
    # It reports verdicts and evidence; it never edits, approves or publishes.
    "claim_verification_flow": FlowSpec("claim_verification_flow", ClaimVerificationFlow.create, ClaimVerificationInput, _claims),
    # SEO feedback loop (D-156): calendar articles' outcomes, then the topic model. One run at a time.
    "editorial_feedback_flow": FlowSpec("editorial_feedback_flow", EditorialFeedbackFlow.create, EditorialFeedbackInput, _site),
    # Performance intelligence (D-182): recommendation-only. One strategy run at a time; one audit run per window.
    "seo_strategist_flow": FlowSpec("seo_strategist_flow", SeoStrategistFlow.create, SeoStrategyInput, _site),
    "content_performance_audit_flow": FlowSpec("content_performance_audit_flow", ContentPerformanceAuditFlow.create, PerformanceAuditInput, lambda i: f"window:{i['window_days']}"),
    # News discovery (unified with Editorial Calendar): finds news topics and schedules them; the calendar drafts them research-first (D-197).
    "news_job_flow": FlowSpec("news_job_flow", NewsJobFlow.create, NEWS_INPUTS["news_job_flow"], lambda i: f"job:{i['job_id']}"),
    "news_ingest_flow": FlowSpec("news_ingest_flow", NewsIngestFlow.create, NEWS_INPUTS["news_ingest_flow"], _site),
    "news_train_flow": FlowSpec("news_train_flow", NewsTrainFlow.create, NEWS_INPUTS["news_train_flow"], _site),
    # CrewAI console (D-98): a crew configuration's test run on an earlier run's inputs. One at a time per crew.
    "crew_test_flow": FlowSpec("crew_test_flow", CrewTestFlow.create, CrewTestInput, lambda i: f"crew:{i['crew']}"),
    # Skills page (D-183): one registry skill tested on one agent, for that run only. One at a time per skill.
    "skill_test_flow": FlowSpec("skill_test_flow", SkillTestFlow.create, SkillTestInput, lambda i: f"skill:{i['skill']}"),
    # Custom flows made in the admin (crew-jobs plan PR 6): one interpreter, one active run per custom flow.
    "custom_flow": FlowSpec("custom_flow", CustomFlow.create, CustomFlowInput, lambda i: f"custom:{i['flow']}"),
}
NEWS_FLOWS = frozenset(n for n in SPECS if n.startswith("news_"))
# Every flow has its own metric label (metrics.flow_label), whatever app/metrics.py lists by hand (D-184).
metrics.FLOWS.update(SPECS)

APPROVAL_ONLY = frozenset({"publish_flow"})
# Runs that write a draft: a review decision cancels them (app/services/review.py). Since D-197 a calendar draft is
# written only by D-179's research and drafting flows (new_article_flow is gone).
DRAFTING_FLOWS = ("optimize_article_flow", "content_research_agent_flow", "draft_topic_flow")
# The flows that drafted before and no longer exist (D-197). Their old runs stay in the run history; they cannot start.
RETIRED_FLOWS = frozenset({"new_article_flow"})
MCP_KICKOFF_ALLOWLIST = frozenset({"news_job_flow", "optimize_article_flow", "content_research_agent_flow", "internal_linking_flow", "tech_audit_flow", "report_flow", "gsc_sync_flow", "ga4_sync_flow"})
CRON_FLOWS = frozenset({"search_submission_flow", "rag_sync_flow", "report_data_flow", "report_email_flow", "alt_text_flow", "content_export_flow", "seo_backfill_flow", "gsc_sync_flow", "ga4_sync_flow", "tech_audit_flow", "recommendations_flow", "keywords_refresh_flow", "outcomes_flow", "retention_flow", "content_maintenance_flow", "drafts_digest_flow", "auto_links_flow", "link_check_flow", "dataforseo_keywords_flow", "serp_ranks_flow", "backlinks_flow", "ai_visibility_flow", "weekly_recommendations_flow", "internal_linking_flow", "reindex_flow", "ask_gaps_flow", "report_flow", "seo_ml_flow", "seo_intel_sync_flow", "rag_reindex_flow", "x_topic_spikes_flow", "backup_flow", "promotion_flow", "content_ideas_flow", "find_content_topics_flow", "reverify_published_flow", "validate_calendar_topic_flow", "schedule_topic_flow", "editorial_feedback_flow", "seo_strategist_flow", "content_performance_audit_flow", "news_train_flow", "image_generation_flow", "video_generation_flow", "custom_flow"})


MANUAL_ONLY = frozenset({"crew_test_flow", "skill_test_flow"})  # started by a person in the console: never by a schedule, a flow or MCP


def check_kickoff(name: str, triggered_by: str) -> None:
    if name in RETIRED_FLOWS:
        raise RunError(410, f"{name} was removed (D-197): calendar drafts, Improve and Regenerate run content_research_agent_flow")
    if name not in SPECS:
        raise RunError(404, f"unknown flow {name}")
    # publish_flow: a human approval in the review UI, or (D-181) the web app's publication tick for a calendar post
    # (POST /editorial/publications/{id}/start, app/services/publication.py), whose every step the web app checks again.
    if name in APPROVAL_ONLY and triggered_by not in ("approval", "publication"):
        raise RunError(403, f"{name} starts only from a human approval in the review UI or the editorial publication tick")
    if triggered_by == "approval" and name not in APPROVAL_ONLY:
        raise RunError(400, "only publish_flow is started by an approval")
    if triggered_by == "publication" and name != "publish_flow":
        raise RunError(400, "only publish_flow is started by the publication tick")
    if triggered_by == "mcp" and name not in MCP_KICKOFF_ALLOWLIST:
        raise RunError(403, f"{name} cannot be started from MCP")
    if name in MANUAL_ONLY and triggered_by != "manual":
        raise RunError(403, f"{name} starts only from the CrewAI console")
    if triggered_by == "cron" and name not in CRON_FLOWS:
        raise RunError(403, f"{name} cannot be scheduled")


def catalogue() -> list[dict[str, Any]]:
    """GET /flows: every flow with its input model as JSON Schema (the console's Run with parameters form), whether a
    schedule may start it, which crews it runs (a crew's test run replays these flows' runs), and what the admin's
    catalogue shows until an admin changes it: label, description, categories and how it may be started (FLOW_INFO below)."""
    from ..crews.config import registry

    crews: dict[str, list[str]] = {}
    for c in registry().values():
        for f in c.replay:
            crews.setdefault(f, []).append(c.crew)
    return [
        {
            "name": name,
            "inputs_schema": spec.input_model.model_json_schema(),
            "approval_only": name in APPROVAL_ONLY,
            "schedulable": name in CRON_FLOWS,
            "mcp": name in MCP_KICKOFF_ALLOWLIST,
            "crews": crews.get(name, []),
            "flow_step": name not in APPROVAL_ONLY and name not in MANUAL_ONLY and name != "custom_flow",
            **{k: v for k, v in flow_info(name).items() if k in ("label", "description", "categories", "start")},
        }
        for name, spec in SPECS.items()
    ]


# --- What the admin's catalogue shows (moks-cms crewai_flows / crewai_crews, migration 0041) ------------------------
#
# What the admin shows about each flow and crew defined in code: a name, one line on what it does, the categories it is
# filed under until an admin changes them, and how a run of it may be started from the console.
#
# The admin keeps its own copy of these in its catalogue (moks-cms crewai_flows / crewai_crews, migration 0041): it adds a
# flow or crew this service reports and the catalogue does not have yet, with these values, and from then on the admin's
# values win (an admin may rename, recategorise, retag, switch off or delete any of them). Categories are organisation only:
# nothing in this service reads them to decide how a flow runs.
#
# `start` (what Run with parameters may do in the console):
# - manual: started by hand with parameters, or by a schedule;
# - review: a drafting flow; its draft is regenerated from the review queue (one open draft per article);
# - approval: started only by a human approval in the review queue;
# - schedule: started by its schedule only (Run now on the schedule);
# - internal: started by other flows (a content flow's story drafts, images, the playground).


FLOW_INFO: dict[str, dict[str, Any]] = {
    "content_research_agent_flow": {"label": "Content research", "categories": ["content", "research"], "start": "review", "description": "The Editorial Researcher researches a calendar topic before it is written: the site's own articles, the shared knowledge base (moks-rag), the search data the DataForSEO jobs already bought, the topic's sources and official documentation. It stores a research brief (verified findings, claims with their sources, conflicts, gaps, a suggested outline and internal links) and writes no article. Every calendar draft starts here, and so do Improve and Regenerate (with the person's feedback, D-197); Draft topic follows a complete brief."},
    "draft_topic_flow": {"label": "Draft topic", "categories": ["content"], "start": "review", "description": "The Content Writer writes a calendar article from its research brief only: H1, SEO title, meta description, slug, focus and secondary keywords, excerpt, body, Open Graph text and source references, checked and its marked commands run in the lab before the draft is saved into the item's post (a command that fails keeps the item from being scheduled). It writes in the item's format (D-346) and checks the text for unsupported claims, filler and keyword stuffing without a model. With feedback (Improve, Regenerate) it revises the item's current draft instead; with sections (Rewrite sections) it rewrites only those and the web app splices them into the post. Never publishes or approves. Add images to draft follows a full draft."},
    "add_images_to_draft_flow": {"label": "Add images to draft", "categories": ["content", "ai"], "start": "review", "description": "Plans and makes a drafted article's images with the site's image generation (cover, technical diagrams the site draws from the article's text, section illustrations) and records each image's alt text, caption, credit, size and how it was made. Never publishes or schedules."},
    "optimize_article_flow": {"label": "Optimize article", "categories": ["content", "seo"], "start": "review", "description": "The Optimization crew turns recommendations into a change set for a published article; the draft waits for review."},
    "publish_flow": {"label": "Publish", "categories": ["content"], "start": "approval", "description": "Publishes an approved draft, verifies it live and submits it to search engines (the publish queues the post's Hybrid RAG sync); and publishes a due calendar post the web app found eligible (validated, checked, approved by a person), then checks it live. Starts only from an approval or the publication tick."},
    "weekly_recommendations_flow": {"label": "Weekly recommendations", "categories": ["seo", "content"], "start": "manual", "description": "Picks this week's articles to improve and starts an Optimize article run for each."},
    "internal_linking_flow": {"label": "Internal linking", "categories": ["seo"], "start": "manual", "description": "Plans internal links between related articles."},
    "report_flow": {"label": "Report", "categories": ["seo"], "start": "manual", "description": "The Report crew writes the weekly or monthly briefing, or analyses a report from the CrewAI console (any dates and categories), checks every number and piece of evidence, renders the PDF and emails it."},
    "tech_audit_flow": {"label": "Technical audit", "categories": ["seo", "monitoring"], "start": "manual", "description": "Crawls the site and records technical SEO issues."},
    "ask_gaps_flow": {"label": "Ask the Blog gaps", "categories": ["research"], "start": "manual", "description": "Groups questions Ask the Blog could not answer into article ideas."},
    "gsc_sync_flow": {"label": "Search Console sync", "categories": ["seo", "automation"], "start": "manual", "description": "Imports Google Search Console data."},
    "ga4_sync_flow": {"label": "GA4 sync", "categories": ["seo", "automation"], "start": "manual", "description": "Imports Google Analytics 4 data."},
    # D-170: the SEO jobs' own flows. Each asks the web app to run the job, passes on its log lines and result, and
    # calls no model itself.
    # D-171: the queue flows. Each runs the queued jobs of one kind until none is due; the web app does each job and
    # returns its log lines. No model is called by the flow.
    "search_submission_flow": {"label": "Search engine submission", "categories": ["seo", "automation"], "start": "manual", "description": "Sends changed posts to search engines (IndexNow, the Google sitemap, URL inspection) from the queue, one batch at a time."},
    "rag_sync_flow": {"label": "Hybrid RAG sync", "categories": ["ai", "automation"], "start": "manual", "description": "Sends each post that was published or changed to the shared Hybrid RAG service (moks-rag, collection cms_content), and removes unpublished ones, from the queue."},
    "report_data_flow": {"label": "Report data", "categories": ["seo"], "start": "manual", "description": "Builds the data of each queued report, stores it and starts the Report flow that writes it."},
    "report_email_flow": {"label": "Report e-mail", "categories": ["seo", "automation"], "start": "manual", "description": "Sends the queued report e-mails."},
    "alt_text_flow": {"label": "AI alt text", "categories": ["content", "ai"], "start": "manual", "description": "Writes alt text for the queued batches of media library images (the web app calls the vision model)."},
    "content_export_flow": {"label": "Content export", "categories": ["automation"], "start": "manual", "description": "Builds each queued content export with its media files and stores the archive."},
    "seo_backfill_flow": {"label": "SEO backfill", "categories": ["seo", "automation"], "start": "manual", "description": "Runs the queued Search Console and GA4 backfill slices (each slice queues the next), and any SEO job queued while the agent was off."},
    "recommendations_flow": {"label": "Recommendations", "categories": ["seo"], "start": "manual", "description": "Runs the SEO recommendation rules on the latest Search Console, GA4 and audit data (with a model's suggestions only when that is switched on in SEO settings). No drafts."},
    "keywords_refresh_flow": {"label": "Keyword refresh", "categories": ["seo", "automation"], "start": "manual", "description": "After the daily Search Console sync: groups the queries into clusters, classifies new queries' intent and checks the tracked keywords for alerts."},
    "outcomes_flow": {"label": "Outcomes", "categories": ["seo"], "start": "manual", "description": "Measures what applied recommendations, published drafts and editorial calendar articles achieved in Search Console and GA4."},
    "content_maintenance_flow": {"label": "Content maintenance", "categories": ["content", "monitoring"], "start": "manual", "description": "Rebuilds each published article's dependency inventory, checks registries for new releases, flags outdated, deprecated or broken examples, and sends Lab-tested corrections to editorial review (never edits a published article)."},
    "retention_flow": {"label": "Data retention", "categories": ["automation"], "start": "manual", "description": "Deletes SEO data, job history and CrewAI run history older than the retention settings."},
    "drafts_digest_flow": {"label": "Drafts digest", "categories": ["content"], "start": "manual", "description": "Emails the weekly digest of drafts waiting for review to its recipients."},
    "auto_links_flow": {"label": "Automatic internal links", "categories": ["seo", "content"], "start": "manual", "description": "Adds the internal links the rules in SEO settings allow to published articles."},
    "link_check_flow": {"label": "Broken link check", "categories": ["seo", "monitoring"], "start": "manual", "description": "Checks the links in published articles and records the broken ones."},
    "dataforseo_keywords_flow": {"label": "Keyword volume and difficulty", "categories": ["seo", "automation"], "start": "manual", "description": "Buys search volume, keyword difficulty, CPC and intent from DataForSEO for the queries whose metrics are stale, within the monthly cap."},
    "serp_ranks_flow": {"label": "Live Google ranks", "categories": ["seo", "automation"], "start": "manual", "description": "Checks the live Google position of every tracked keyword through DataForSEO, within the monthly cap."},
    "backlinks_flow": {"label": "Backlinks", "categories": ["seo", "automation"], "start": "manual", "description": "Takes a snapshot of the site's referring domains from DataForSEO's Backlinks API, within the monthly cap."},
    "ai_visibility_flow": {"label": "AI visibility", "categories": ["seo", "ai"], "start": "manual", "description": "Asks AI assistants the tracked prompts and records whether the site is cited, within the monthly cap. The web app calls the models."},
    "promotion_flow": {"label": "Promotion", "categories": ["content"], "start": "manual", "description": "The Promotion crew scores where to share new articles and drafts the posts."},
    "find_content_topics_flow": {"label": "Find content topics", "categories": ["content", "research"], "start": "schedule", "description": "Runs every hour and asks each topic source only when it is due (its interval; a back-off after failures): X trends and searches, DataForSEO keyword ideas for the seed keywords, the content sources' stories (RSS and news), Search Console gaps and content ideas. Normalizes them, merges the same story found in several places, drops repeats of topics it has and of articles published or scheduled, and stores only new topics with their sources, times and signals. A failing source never stops the others. Then the Editorial Strategist validates the new topics in the same run (up to 30): valid ones wait for a date, invalid ones go to the Invalid topics list; any it leaves are validated by Validate calendar topics. Nothing is ranked, scheduled or written."},
    "validate_calendar_topic_flow": {"label": "Validate calendar topics", "categories": ["content", "research"], "start": "manual", "description": "The Editorial Strategist (cms-primary; skills content-research and seo-content-optimization) validates new topics: relevance, freshness, search intent, SEO opportunity, originality, plausibility and overlap with the site's articles. Keeps the original title and description and stores an improved title, description, angle, audience, keywords, a score, an explanation, evidence and model metadata. Each topic becomes valid, invalid, held or failed. Runs a person's Validate or Revalidate, and validates whatever a discovery run left (discovery validates what it finds itself). Nothing is scheduled or written."},
    "schedule_topic_flow": {"label": "Schedule topics", "categories": ["content", "research"], "start": "manual", "description": "Ranks the valid topics with deterministic code and fixed weights (SEO opportunity 25 %, trending potential 20 %, audience relevance 20 %, freshness 15 %, search intent 10 %, editorial priority 10 %), with normalisation, freshness decay and duplicate penalties, and gives the best (at most five a run) calendar dates under the publishing settings. Atomic claims: never schedules a topic twice. Unselected valid topics stay eligible. Nothing is written or published."},
    "editorial_feedback_flow": {"label": "SEO feedback", "categories": ["content", "seo"], "start": "schedule", "description": "Measures every published calendar article in Search Console and GA4 at 7, 28 and 56 days, then trains the topic model on what was predicted at scheduling against what the articles achieved. A model is activated only when it ranks held-out articles better than the fixed ranking weights; it is reported, scheduling always uses the weights. No model call; nothing is changed or published."},
    "visual_auditor_flow": {"label": "Visual audit", "categories": ["content", "ai"], "start": "internal", "description": "The Visual Auditor (cms-vision, with the image-seo and technical-diagram-review skills) looks at every image file of a draft: relevance to the article and its section, accuracy, alt text, caption, sharpness, crop, shape, legibility and, for diagrams, whether they say what the article says. It reports per image; an image it could not judge is unverified, never passed. It never changes an image or a post. Started by the web app's quality check run."},
    "editorial_quality_flow": {"label": "Editorial quality review", "categories": ["content", "ai"], "start": "internal", "description": "The Editorial Quality Reviewer reads a draft against its research facts, sources and the style guide: unsupported claims, technical accuracy, search intent, relevance, completeness and originality, with a verdict. It reports; it never edits. Started by the web app's quality check run."},
    "claim_verification_flow": {"label": "Claim verification pilot", "categories": ["content", "ai"], "start": "internal", "description": "Checks the claims of a draft an editor opted in to the claim-verification pilot against the knowledge base, through moks-rag's claim verifier (LangGraph and LiteLLM): each claim is supported, contradicted or without enough evidence, with the passages it rests on, bound to the exact draft revision. A verifier that fails is reported as unavailable, never as missing evidence. It never edits, approves or publishes; a draft in the pilot cannot be published. Off unless Settings → AI & SEO → Claim verification pilot is on; the review page's Opt in and Verify again start it."},
    "seo_strategist_flow": {"label": "SEO strategy", "categories": ["seo", "research"], "start": "manual", "description": "The SEO Strategist reads Search Console, GA4, DataForSEO and the published articles (with how fresh each source is) and recommends new topics and changes to existing articles: metadata, refreshes, expansions, internal links, cannibalization and search intent. Each recommendation cites its evidence, marked actual, estimate or missing, and waits for a person in Recommendations. Nothing on the site is changed."},
    "content_performance_audit_flow": {"label": "Content performance audit", "categories": ["seo", "content"], "start": "manual", "description": "Measures every published article over 7, 30, 60 or 90 days against the period before: traffic, impressions, clicks, CTR, rankings and engagement. The Content Performance Analyst labels each article on the fast model and analyses the ones that need a closer look on the primary model (decay, low CTR, outdated references, intent mismatch). Its recommendations wait for a person in Recommendations. Nothing on the site is changed."},
    "content_ideas_flow": {"label": "Content ideas", "categories": ["content", "research"], "start": "manual", "description": "Turns community and search signals into article ideas for the calendar."},
    "custom_flow": {"label": "Step flow runner", "categories": ["automation"], "start": "internal", "description": "Runs a flow made of steps (crews, other flows, conditions, drafts). Each such flow is listed under its own name."},
    "news_job_flow": {"label": "News discovery flow", "categories": ["content", "automation"], "start": "internal", "description": "Finds trending news topics from configured sources, adds them to the Editorial Calendar with a schedule, and starts drafting them (content_research_agent_flow, then draft_topic_flow and add_images_to_draft_flow)."},
    "news_ingest_flow": {"label": "Content ingest", "categories": ["content", "automation"], "start": "manual", "description": "Fetches and stores items from the content sources."},
    "news_train_flow": {"label": "News topic training", "categories": ["ai", "content"], "start": "manual", "description": "Retrains the topic classifier news ingest uses to file stories under the content topics, from labelled items (Claude bootstrap labels and editors' category corrections), and the ranker once there are enough review decisions. A new model serves only when it scores better on the same hold-out. Model calls only when Bootstrap labels is asked for. Editorial → Settings → Library → Topic categories → Retrain now starts it."},
    "reindex_flow": {"label": "Reindex", "categories": ["ai", "automation"], "start": "manual", "description": "The article index's full rebuild, the same as Hybrid RAG reindex: sends every published post to moks-rag's cms_content one at a time and removes every other post, saying what happened to each (only the articles named, when given). The site's weekly index pipeline and the Reindex button start it."},
    "seo_intel_sync_flow": {"label": "SEO knowledge sync", "categories": ["ai", "seo"], "start": "manual", "description": "Sends the keyword clusters and Search Console performance to the shared knowledge base (moks-rag, collection seo_intel) the agents ground new articles in."},
    "rag_reindex_flow": {"label": "Hybrid RAG reindex", "categories": ["ai", "automation"], "start": "manual", "description": "Sends every published post to the shared Hybrid RAG service (moks-rag, collection cms_content) one at a time and removes every other post from it, saying what happened to each. Settings → AI & SEO → Hybrid RAG → Reindex all posts starts it."},
    "x_topic_spikes_flow": {"label": "X topic spikes", "categories": ["seo", "content"], "start": "manual", "description": "Counts daily posts on X for each configured topic (X API v2), logs every topic's counts and baseline, and adds unscheduled editorial calendar ideas when a topic spikes. Editorial → Settings → Topic discovery → X topic spikes starts it."},
    "reverify_published_flow": {"label": "Re-verify published posts", "categories": ["content", "monitoring"], "start": "manual", "description": "Runs again, in the lab, the commands of a published post that passed the lab before, one post at a time: every hour it asks whether the next post is due (each post once a week, spread across the week) and takes any post a person asked to re-verify (the editor's Re-verify) first. A command that now fails flags the post in the Calendar's Needs attention; the live post is never changed. No model is called."},
    "backup_flow": {"label": "Website backup", "categories": ["automation", "monitoring"], "start": "manual", "description": "Has the web app make a complete backup of the site (every database table, every file in the bucket, configuration, a signed manifest and checksums), follows it until it is verified, and reports the archive, its size and where it is stored. The web app builds and checks the archive; no model is called."},
    "image_generation_flow": {"label": "Image generation", "categories": ["content", "ai"], "start": "manual", "description": "The Visual crew plans an image, writes the model prompt, generates it through LiteLLM, reviews it and writes its title, alt text and tags; the web app saves it to the media library. It also drafts the words of an infographic, which the site draws. Media → Generate and the editors start it."},
    "video_generation_flow": {"label": "Video generation", "categories": ["content", "ai"], "start": "manual", "description": "The Visual crew writes the prompt for a short clip; LiteLLM's video model makes it and the web app saves it to the media library. Media → Generate and the editor start it."},
    "seo_ml_flow": {"label": "ML models", "categories": ["ai", "seo"], "start": "manual", "description": "Retrains the SEO models (decay, query clusters, intent, priority, related articles)."},
    "crew_test_flow": {"label": "Crew test run", "categories": ["automation"], "start": "internal", "description": "Runs one crew with edited prompts on the inputs of an earlier run (Crews → Test run). Saves nothing."},
    "skill_test_flow": {"label": "Skill test run", "categories": ["automation"], "start": "internal", "description": "Runs one agent once with one registry skill added for that run only, on an input typed on the Skills page (Skills → Test). Saves nothing."},
}

CREW_CATEGORIES: dict[str, list[str]] = {
    "optimization": ["content", "seo"],
    "report": ["seo"],
    "promotion": ["content"],
    "visual": ["content", "ai"],
}


def flow_info(name: str) -> dict[str, Any]:
    return FLOW_INFO.get(name) or {"label": name.removesuffix("_flow").replace("_", " ").capitalize(), "categories": [], "start": "manual", "description": ""}
