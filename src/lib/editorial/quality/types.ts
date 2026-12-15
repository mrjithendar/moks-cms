/**
 * Article quality validation (D-180): the shared types. Browser-safe (the Quality panel imports them).
 *
 * A check run looks at one post as it is now and gives every check one of five statuses:
 * - passed      the check was made and the post meets it;
 * - failed      the check was made and the post does not meet it;
 * - warning     worth a person's look, never blocking;
 * - unverified  the check could not be made (a model or service failed, data is missing): never read as a pass;
 * - skipped     the check does not apply to this post (no diagrams, no technical content, no limit set).
 *
 * A failed or unverified **mandatory** check blocks the person's approval; warnings and skipped checks never do.
 */
export const CHECK_STATUSES = ["passed", "failed", "warning", "unverified", "skipped"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export const CHECK_CATEGORIES = ["content", "seo", "images", "workflow"] as const;
export type CheckCategory = (typeof CHECK_CATEGORIES)[number];

/** Who makes the check: the web app's rules (at once), the Editorial Quality Reviewer, or the Visual Auditor. */
export type CheckSource = "rules" | "editorial" | "visual";

export type CheckDef = {
  id: string;
  category: CheckCategory;
  label: string;
  /** A failed or unverified mandatory check blocks approval. */
  mandatory: boolean;
  source: CheckSource;
  /** Bumped when what the check means changes, so stored results say which rules made them. */
  version: string;
  /** One line for the panel: what the check looks at. */
  about: string;
};

export type CheckResult = { checkId: string; status: CheckStatus; explanation: string; evidence: Record<string, unknown> };

export type StoredCheck = CheckResult & { category: CheckCategory; mandatory: boolean; source: CheckSource; checkVersion: string; checkedAt: string; label: string };

/** Agent sources a run waits for. */
export type AgentSource = "visual" | "editorial";

export type RunStatus = "running" | "complete" | "cancelled";
export type Readiness = "ready_for_review" | "blocked";

export type QualityRun = {
  id: string;
  calendarId: string | null;
  postId: string;
  version: string;
  contentHash: string;
  postVersion: number;
  trigger: "pipeline" | "edit" | "rerun" | "manual";
  requestedBy: string | null;
  status: RunStatus;
  readiness: Readiness | null;
  pending: AgentSource[];
  agentRuns: Partial<Record<AgentSource, string>>;
  summary: Partial<Record<CheckStatus, number>>;
  startedAt: string;
  finishedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  approvalNote: string | null;
};

/** The visual audit of one image (seo_visual_audits). */
export type VisualAuditRow = {
  imageKey: string;
  src: string;
  mediaId: string | null;
  role: ImageRole;
  verdict: "pass" | "fix" | "fail" | "unverified";
  score: number | null;
  aspects: Partial<Record<VisualAspect, CheckStatus>>;
  issues: string[];
  suggestedAlt: string | null;
  model: string | null;
  flowRunId: string | null;
};

export type ImageRole = "featured" | "social" | "inline" | "infographic";

/** What the Visual Auditor is asked to judge for each image; its missing requirements name these. */
export const VISUAL_ASPECTS = ["relevance", "accuracy", "alt_text", "caption", "resolution", "crop", "aspect_ratio", "accessibility", "diagram"] as const;
export type VisualAspect = (typeof VISUAL_ASPECTS)[number];

/** The gate other code reads (Phase 8's publish eligibility, the calendar's quality column). */
export type GateFailure = { checkId: string; label: string; status: "failed" | "unverified"; explanation: string };
export type QualityGate = {
  /** The quality gate is switched on (Editorial → Editorial Settings → Writing → Quality Controls → Quality review). */
  required: boolean;
  passed: boolean;
  status: "passed" | "blocked" | "running" | "not_run" | "stale";
  runId: string | null;
  checkedAt: string | null;
  failures: GateFailure[];
  approval: { by: string; at: string; runId: string } | null;
};
