/**
 * The three kinds of generation the publishing experience offers (D-147) and the stages a job shows. Pure and
 * client-safe: the status card, the job API, the logs and the metrics name them the same way.
 *
 * A job's type is derived from what is already recorded (no column): an infographic draft (kind `infographic`), a
 * featured image (an image job whose purpose is `featured`), or an article image (any other image job). Video jobs are
 * still possible from Media → Generate and are named `video_generation`.
 */

export const JOB_TYPES = ["featured_image_generation", "article_image_generation", "infographic_generation", "video_generation"] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_TYPE_LABEL: Record<JobType, string> = {
  featured_image_generation: "Featured image",
  article_image_generation: "Article image",
  infographic_generation: "Infographic",
  video_generation: "Video",
};

export function jobTypeOf(job: { kind: string; purpose?: string | null }): JobType {
  if (job.kind === "infographic") return "infographic_generation";
  if (job.kind === "video") return "video_generation";
  return job.purpose === "featured" ? "featured_image_generation" : "article_image_generation";
}

/**
 * What the author sees while a job runs: real execution stages, not a percentage the flow cannot measure. Mapped from
 * the job's status and the flow's current step (app/flows/media.py: prepare, prompt, generate, review, metadata, store;
 * an infographic: draft, store).
 */
export const STAGES = ["queued", "preparing", "generating", "validating", "storing", "completed"] as const;
export type Stage = (typeof STAGES)[number] | "failed" | "cancelled";

export const STAGE_LABEL: Record<Stage, string> = {
  queued: "Queued",
  preparing: "Preparing content",
  generating: "Generating image",
  validating: "Validating result",
  storing: "Saving image",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function jobStage(job: { kind: string; status: string; step?: string | null }): Stage {
  if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") return job.status;
  if (job.status === "pending" || job.status === "queued") return "queued";
  if (job.status === "reviewing") return "validating";
  switch (job.step) {
    case "generate":
      return "generating";
    case "review":
    case "metadata":
      return "validating";
    case "store":
      return "storing";
    default:
      // prepare, prompt, draft (an infographic's words), or no step reported yet
      return "preparing";
  }
}

/** The stage list a job of this type goes through (an infographic draft generates words, not an image). */
export function stagesFor(type: JobType): Stage[] {
  return type === "infographic_generation" ? ["queued", "preparing", "validating", "completed"] : [...STAGES];
}

/** A failure's code as a bounded metric label (error_category). */
export function errorCategory(code: string | null | undefined): string {
  const c = (code ?? "").toLowerCase();
  if (!c) return "unknown";
  if (["budget", "quota", "timeout", "auth", "model", "refused", "unsupported", "unavailable", "cancelled", "stalled", "flow_off", "agent_unavailable", "agent_refused", "no_output", "review_rejected"].includes(c)) return c;
  if (c.startsWith("invalid") || c === "empty" || c === "too_large") return "invalid_output";
  if (c.startsWith("llm") || c.includes("gateway")) return "llm";
  return "other";
}
