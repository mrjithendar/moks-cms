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
  /** The quality version that added the check (absent: since the first). Runs of older versions do not need it. */
  since?: string;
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
  /**
   * Phase 11 (D-355): critical blockers of the latest run of the current version (claims without evidence, invented
   * citations, failed Lab runs, wrong versions, fact-check errors, no research). They hold even when the gate is off.
   */
  critical: GateFailure[];
  approval: { by: string; at: string; runId: string } | null;
};

// --- Claim-to-evidence (Phase 11, D-355) -----------------------------------------------------------------------------

/** What a material claim's evidence says about it (claims.ts). */
export const CLAIM_VERDICTS = ["supported", "contradicted", "unsupported", "outdated", "opinion", "needs_review"] as const;
export type ClaimVerdict = (typeof CLAIM_VERDICTS)[number];
export const CLAIM_VERDICT_LABELS: Record<ClaimVerdict, string> = {
  supported: "Supported",
  contradicted: "Contradicted",
  unsupported: "Unsupported",
  outdated: "Outdated",
  opinion: "Opinion",
  needs_review: "Requires human review",
};
export type ClaimKind = "number" | "quantity" | "version" | "date" | "production" | "first_hand";
export type ClaimConfidence = "high" | "medium" | "low";
export const CLAIM_DECISIONS = ["accepted", "rejected"] as const;
export type ClaimDecision = (typeof CLAIM_DECISIONS)[number];

/** One piece of evidence on record for an article: what a claim is matched against. */
export type EvidenceItem = {
  kind: "research" | "excerpt" | "lab" | "author_notes";
  /** Where it is kept: "research:<claim id>", "evidence:<id>", "lab:<block>", "notes", "experience:<id>" (KAN-168). */
  ref: string;
  text: string;
  url: string | null;
  version: string | null;
  stale: boolean;
  versionMismatch: boolean;
  retrievedAt: string | null;
  /** KAN-168: where an approved experience happened (ref "experience:<id>"); a claim naming another organisation is not supported by it. */
  scope?: string;
  /** KAN-172: the credibility score (0–100) of the source behind a research or excerpt item; absent on briefs stored before it. */
  credibility?: number | null;
};

/**
 * KAN-175 (D-380): a point two sources the research read state differently (the opposite meaning, another value or
 * another version), as the research run's evidence check recorded it: the research claim, what differs and each side's
 * excerpt with its source.
 */
export type SourceConflict = { claim: string; kind: string; sides: { text: string; url: string | null }[]; note: string };

export type EvaluatedClaim = {
  key: string;
  position: number;
  section: string | null;
  claim: string;
  kinds: ClaimKind[];
  material: boolean;
  verdict: ClaimVerdict;
  confidence: ClaimConfidence;
  /** How the verdict was reached (lab, excerpt, research, author_notes, version_compare, no_evidence, …). */
  method: string;
  reason: string;
  evidenceRef: string | null;
  sourceUrl: string | null;
  applicableVersion: string | null;
  evidence: { kind: EvidenceItem["kind"]; excerpt: string; overlap: number; retrievedAt: string | null; stale: boolean } | null;
  review: { decision: ClaimDecision; by: string; at: string; note: string | null } | null;
  /** It blocks approval (claims.ts claimBlocks). */
  blocking: boolean;
};
