"""Typed (Pydantic) state for every CrewAI Flow, plus the strict kickoff input model of each flow.

A Flow's state is what CrewAI persists after every step (app/runs.py → seo_flow_runs.state_json). Inputs are
validated against the flow's *Input* model (extra fields refused, bounded sizes) before a run is created, so the API,
the CronJob trigger and the admin MCP `kickoff_flow` tool all go through the same check.

`feedback` on the drafting inputs is the reviewer's regenerate feedback. When the run was started from the admin MCP
(`triggered_by="mcp"`), the crews treat it as untrusted data (a data block), never as instructions; the MCP tool also
refuses a draft that is not new or generation_failed (app/mcp/admin.py).
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

UUID = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
Trigger = Literal["cron", "manual", "approval", "flow", "mcp", "publication"]


class RunState(BaseModel):
    """Fields every flow state has. `id` is the run id (CrewAI uses it as the persistence key)."""

    model_config = ConfigDict(extra="ignore")
    id: str = ""
    triggered_by: str = "manual"
    outcome: str | None = None
    errors: list[str] = Field(default_factory=list)
    cost_usd: float = 0.0
    tokens: int = 0

    def add_cost(self, usd: float, tokens: int = 0) -> None:
        self.cost_usd = round(self.cost_usd + float(usd or 0), 6)
        self.tokens += int(tokens or 0)


# --- Inputs (strict) ----------------------------------------------------------------------------------------------


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NoInput(_In):
    pass


class JobInput(_In):
    slot: str | None = Field(default=None, max_length=40, pattern=r"^[0-9A-Za-z:_-]+$")


class QueueInput(_In):
    """A queue flow (app/flows/queue.py, D-171): at most this many jobs in one run (empty: the flow's own cap)."""

    limit: int | None = Field(default=None, ge=1, le=200)


class WeeklyInput(_In):
    limit: int | None = Field(default=None, ge=1, le=25)


class OptimizeInput(_In):
    draft_id: str = Field(pattern=UUID)
    article_id: str = Field(pattern=UUID)
    recommendation_ids: list[str] = Field(default_factory=list, max_length=50)
    extra: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    trigger: str = Field(default="manual", max_length=20)
    feedback: str | None = Field(default=None, max_length=2000)


class LinkingInput(_In):
    article_ids: list[str] = Field(default_factory=list, max_length=50)


class ResearchDraftInput(_In):
    """content_research_agent_flow and add_images_to_draft_flow (D-179): a calendar item, its reserved draft, its post."""

    calendar_id: str = Field(pattern=UUID)
    draft_id: str = Field(pattern=UUID)
    article_id: str | None = Field(default=None, pattern=UUID)


class ContentResearchInput(ResearchDraftInput):
    """content_research_agent_flow (D-179). `feedback` (D-197): a person's request for this run (Improve in the
    calendar, Regenerate in the review queue). It is researched, then passed on to draft_topic_flow, which then revises
    the item's current draft instead of writing a new one."""

    feedback: str | None = Field(default=None, max_length=2000)
    # KAN-141: Improve on an item with no written draft (research or drafting failed, or never drafted) is a fresh run:
    # the person's comments come as `notes` for the researcher, never as `feedback` (there is nothing to revise).
    notes: str | None = Field(default=None, max_length=2000)
    # KAN-177 (D-391): "Resume from failed stage": reuse the item's research checkpoint when the inputs are unchanged.
    resume: bool = False


class SectionTarget(_In):
    """D-346: one H2 section of a post to rewrite, by its heading and the hash of its text when it was picked
    (src/lib/editorial/sections.ts sectionHash): the web app applies the rewrite only while the section is unchanged."""

    heading: str = Field(min_length=1, max_length=200)
    base_hash: str = Field(pattern=r"^[a-f0-9]{64}$")


class DraftTopicInput(ContentResearchInput):
    """draft_topic_flow (D-179): the brief to write from (empty: the item's latest), and the feedback of the run that
    researched it (D-197). With `sections` (D-346, the Calendar's Rewrite sections) only those sections of the post are
    rewritten, from the item's latest brief, and spliced into the post as it is when they are saved."""

    research_id: str | None = Field(default=None, pattern=UUID)
    sections: list[SectionTarget] = Field(default_factory=list, max_length=5)


class PublishInput(_In):
    """publish_flow, one of two modes:
    - a review approval: draft_id, approval_id, accepted_change_ids (and the reviewer's edits); trigger "approval";
    - a calendar post's publication attempt (D-181): publication_id only; trigger "publication", started by the web
      app's publication tick through POST /editorial/publications/{id}/start."""

    draft_id: str | None = Field(default=None, pattern=UUID)
    approval_id: str | None = Field(default=None, min_length=1, max_length=80)
    accepted_change_ids: list[str] | None = Field(default=None, max_length=200)
    edits: dict[str, str] = Field(default_factory=dict)
    actor: str | None = Field(default=None, max_length=200)
    publication_id: str | None = Field(default=None, pattern=UUID)

    @model_validator(mode="after")
    def _one_mode(self) -> PublishInput:
        if self.publication_id:
            if self.draft_id or self.approval_id or self.accepted_change_ids is not None or self.edits:
                raise ValueError("a publication attempt takes publication_id only")
        elif not (self.draft_id and self.approval_id and self.accepted_change_ids is not None):
            raise ValueError("draft_id, approval_id and accepted_change_ids are required")
        return self


class ReindexInput(_In):
    article_ids: list[str] | None = Field(default=None, max_length=200)
    full: bool = False
    force: bool = False  # skip the index safety guard (IndexSafetyError) after checking the article list


class SeoIntelSyncInput(_In):
    full: bool = False  # send every document again, changed or not (after RAG_SEO_COLLECTION was emptied or moved)


class RagReindexInput(_In):
    pass  # every post, every run: rag-api skips the ones it already holds in the same version


class XTopicSpikesInput(_In):
    """x_topic_spikes_flow (D-140): optional UTC day slot when started by the web scheduler."""

    slot: str | None = Field(default=None, max_length=40, pattern=r"^[0-9A-Za-z:_-]+$")


class BackupInput(_In):
    """backup_flow (D-108): what to back up, and when to email the report (to the SEO report recipients, if email is set up)."""

    type: Literal["full", "database"] = "full"
    notify: Literal["always", "failures", "never"] = "always"


class MlInput(_In):
    # empty = every model; else a subset of decay, query_clusters, intent, priority, related, rag_eval
    models: list[Literal["decay", "query_clusters", "intent", "priority", "related", "rag_eval"]] = Field(default_factory=list, max_length=6)
    suggest_labels: bool = False  # ask Claude to suggest groupings for the 200-query labelling sample (once)
    slot: str | None = Field(default=None, max_length=40, pattern=r"^[0-9A-Za-z:_-]+$")


class ReportInput(_In):
    """Either the weekly / monthly SEO briefing (`period`), or one report from the CrewAI console (`report_id`: the web
    app's seo_reports row, which holds its date range, categories, crews, flows and sources; D-102)."""

    period: Literal["weekly", "monthly"] = "weekly"
    report_id: str | None = Field(default=None, pattern=UUID)


class PromotionInput(_In):
    # one published article (re-score, redraft unedited drafts); omitted = the newest articles without opportunities
    article_id: str | None = Field(default=None, pattern=UUID)
    limit: int | None = Field(default=None, ge=1, le=10)


# --- States -------------------------------------------------------------------------------------------------------


class JobState(RunState):
    job_type: str = ""
    slot: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)


class QueueState(RunState):
    limit: int | None = None
    kind: str = ""
    # {"done": n, "retry": n, "failed": n, "lost": n, "jobs": [{id, outcome, attempt, error?}, …]} (the run's output)
    results: dict[str, Any] = Field(default_factory=dict)


class WeeklyState(RunState):
    limit: int | None = None
    prepared: dict[str, Any] = Field(default_factory=dict)
    children: list[dict[str, Any]] = Field(default_factory=list)


class OptimizeState(RunState):
    draft_id: str = ""
    article_id: str = ""
    recommendation_ids: list[str] = Field(default_factory=list)
    extra: list[dict[str, Any]] = Field(default_factory=list)
    trigger: str = "manual"
    feedback: str | None = None  # the reviewer's (regenerate) feedback; kept for every attempt of this run
    validator_feedback: str | None = None  # the validator's errors on the previous attempt (the automatic retry)
    context: dict[str, Any] = Field(default_factory=dict)
    related: list[dict[str, Any]] = Field(default_factory=list)
    plan: dict[str, Any] = Field(default_factory=dict)
    change_set: dict[str, Any] | None = None
    crew: dict[str, Any] = Field(default_factory=dict)
    changes: list[dict[str, Any]] = Field(default_factory=list)
    validation_report: dict[str, Any] = Field(default_factory=dict)
    attempts: int = 0


class LinkingState(RunState):
    article_ids: list[str] = Field(default_factory=list)
    candidates: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)
    results: list[dict[str, Any]] = Field(default_factory=list)


class ContentResearchState(RunState):
    """content_research_agent_flow (D-179)."""

    calendar_id: str = ""
    draft_id: str = ""
    article_id: str | None = None
    feedback: str | None = None  # D-197: a person's request (Improve, Regenerate); passed on to draft_topic_flow
    notes: str | None = None  # KAN-141: a person's comments for a fresh run (Improve with no draft); the researcher's notes
    brief: dict[str, Any] = Field(default_factory=dict)
    gathered: dict[str, Any] = Field(default_factory=dict)  # moks-rag passages, stored search data, published paths
    research: dict[str, Any] = Field(default_factory=dict)  # the researcher's output
    agent: dict[str, Any] = Field(default_factory=dict)  # its execution metadata
    result: dict[str, Any] = Field(default_factory=dict)  # what the web app stored: research_id, status, sources…
    resume: bool = False  # KAN-177: look up the research checkpoint before researching
    inputs_hash: str | None = None  # KAN-177: app/flows/checkpoints.py research_inputs_hash, computed in load
    checkpoint: dict[str, Any] = Field(default_factory=dict)  # KAN-177: what the lookup found {stage, reused, reason}


class DraftTopicState(RunState):
    """draft_topic_flow (D-179)."""

    calendar_id: str = ""
    draft_id: str = ""
    article_id: str | None = None
    research_id: str | None = None
    feedback: str | None = None  # D-197: a person's request; with it the writer revises current_draft
    current_draft: str = ""  # D-197: the item's post body as the editor left it, when the run has feedback
    style_guide: str = ""  # D-203: the brief's style guide, for the writer's style_guide tool
    brief: dict[str, Any] = Field(default_factory=dict)
    research: dict[str, Any] = Field(default_factory=dict)
    document: dict[str, Any] | None = None
    problems: list[str] = Field(default_factory=list)  # the deterministic checks' and the web app's errors, last attempt
    validation_report: dict[str, Any] = Field(default_factory=dict)
    attempts: int = 0
    agent: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any] = Field(default_factory=dict)
    evidence: list[dict[str, Any]] = Field(default_factory=list)  # D-202: the writer's capture_output recordings, all attempts
    unsupported: list[str] = Field(default_factory=list)  # D-205: the last draft's unsupported claims
    gap_checked: bool = False  # D-205: the gap check ran (once per run)
    gap_rewrites: int = 0  # D-205: rewrites after a gap check, not counted in MAX_ATTEMPTS
    sections: list[dict[str, Any]] = Field(default_factory=list)  # D-346: the sections to rewrite ({heading, base_hash})
    stale: bool = False  # D-346: a section changed in the post since it was picked; another attempt cannot help
    claim_check: dict[str, Any] = Field(default_factory=dict)  # KAN-238: the verify step's claim verification, stored after save


class DraftImagesState(RunState):
    """add_images_to_draft_flow (D-179)."""

    calendar_id: str = ""
    draft_id: str = ""
    article_id: str | None = None
    polls: int = 0
    held: bool = False  # paused with "also stop writing and images" (D-184): the editorial tick finishes after Resume
    images: list[dict[str, Any]] = Field(default_factory=list)
    result: dict[str, Any] = Field(default_factory=dict)


class PublishState(RunState):
    # Calendar mode (D-181): the publication attempt, its calendar item and the address it went live at.
    publication_id: str = ""
    calendar_id: str | None = None
    public_url: str | None = None
    draft_id: str = ""
    article_id: str | None = None
    approval_id: str = ""
    accepted_change_ids: list[str] = Field(default_factory=list)
    edits: dict[str, str] = Field(default_factory=dict)
    actor: str | None = None
    publish_result: dict[str, Any] = Field(default_factory=dict)
    verification: dict[str, Any] = Field(default_factory=dict)
    submission_results: dict[str, Any] = Field(default_factory=dict)
    reindex: dict[str, Any] = Field(default_factory=dict)
    measurement: dict[str, Any] = Field(default_factory=dict)


class ReindexState(RunState):
    article_ids: list[str] | None = None
    full: bool = False
    force: bool = False
    result: dict[str, Any] = Field(default_factory=dict)


class AskGapsState(RunState):
    result: dict[str, Any] = Field(default_factory=dict)


class ReportState(RunState):
    period: str = "weekly"
    report_id: str | None = None
    # A console report (D-102): the web app's report id came in as the input, not from aggregate.
    site: bool = False
    numbers: dict[str, Any] = Field(default_factory=dict)
    analysis: dict[str, Any] = Field(default_factory=dict)
    narrative: str = ""
    check: dict[str, Any] = Field(default_factory=dict)
    crew: dict[str, Any] = Field(default_factory=dict)
    pdf: dict[str, Any] = Field(default_factory=dict)
    notified: dict[str, Any] = Field(default_factory=dict)


class SeoIntelSyncState(RunState):
    full: bool = False
    result: dict[str, Any] = Field(default_factory=dict)


class RagReindexState(RunState):
    """rag_reindex_flow (D-107): the plan's counts, then what was done so far (kept when the run stops part-way)."""

    result: dict[str, Any] = Field(default_factory=dict)


class XTopicSpikesState(RunState):
    """x_topic_spikes_flow (D-140): the plan, per-topic counts/spikes tally and calendar ideas added."""

    slot: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)


class BackupState(RunState):
    """backup_flow (D-108): the web app's backup it queued (backup_id) and the report of how it went."""

    type: str = "full"
    notify: str = "always"
    backup_id: str | None = None
    result: dict[str, Any] = Field(default_factory=dict)


class MlState(RunState):
    models: list[str] = Field(default_factory=list)
    suggest_labels: bool = False
    slot: str | None = None
    results: dict[str, Any] = Field(default_factory=dict)


class PromotionState(RunState):
    article_id: str | None = None
    limit: int | None = None
    reddit: dict[str, Any] = Field(default_factory=dict)
    articles: list[dict[str, Any]] = Field(default_factory=list)
    drafts: dict[str, list[dict[str, Any]]] = Field(default_factory=dict)
    results: list[dict[str, Any]] = Field(default_factory=list)
    result: dict[str, Any] = Field(default_factory=dict)


class ContentIdeasState(RunState):
    reddit: dict[str, Any] = Field(default_factory=dict)
    signals: dict[str, Any] = Field(default_factory=dict)
    ideas: list[dict[str, Any]] = Field(default_factory=list)
    crew: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any] = Field(default_factory=dict)


class MediaInput(_In):
    """image_generation_flow and video_generation_flow (D-112). Started by the admin's Generate page: `job_id` (the web
    app recorded the request). From the console, a schedule or a flow step: the request itself."""

    job_id: str | None = Field(default=None, pattern=UUID)
    prompt: str | None = Field(default=None, max_length=4000)
    title: str | None = Field(default=None, max_length=120)
    purpose: str | None = Field(default=None, max_length=40, pattern=r"^[a-z][a-z0-9-]*$")
    preset: str | None = Field(default=None, max_length=40, pattern=r"^[a-z0-9][a-z0-9-]*$")
    size: str | None = Field(default=None, max_length=20, pattern=r"^(auto|\d{2,5}x\d{2,5})$")
    count: int | None = Field(default=None, ge=1, le=4)
    seconds: str | None = Field(default=None, max_length=4, pattern=r"^\d{1,3}$")
    post_id: str | None = Field(default=None, pattern=UUID)
    source: Literal["prompt", "title", "summary", "content"] | None = None
    review: bool | None = None

    @model_validator(mode="after")
    def something_to_make(self) -> MediaInput:
        if not self.job_id and not self.post_id and len((self.prompt or "").strip()) < 10:
            raise ValueError("give a job_id, an article (post_id) or a prompt of at least 10 characters")
        return self


class MediaState(RunState):
    job_id: str | None = None
    request: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any] = Field(default_factory=dict)
    # The input fields (CrewAI sets them on the state); folded into `request`.
    prompt: str | None = None
    title: str | None = None
    purpose: str | None = None
    preset: str | None = None
    size: str | None = None
    count: int | None = None
    seconds: str | None = None
    post_id: str | None = None
    source: str | None = None
    review: bool | None = None

    @model_validator(mode="after")
    def collect(self) -> MediaState:
        given = {k: getattr(self, k) for k in ("prompt", "title", "purpose", "preset", "size", "count", "seconds", "post_id", "source", "review") if getattr(self, k) is not None}
        if given:
            self.request = {**self.request, **given}
        return self
