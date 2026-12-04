import { jobTypeOf } from "./job-types";

/** A restarted job keeps the replaced run's id behind this mark (lib/media-gen/jobs.ts). */
const SUPERSEDED = "superseded:";

type JobLike = {
  id: string;
  kind: string;
  purpose: string;
  status: string;
  flow: string | null;
  mode: string;
  runId: string | null;
  postId: string | null;
  pageSlug?: string | null;
  userId: string | null;
  backend: Record<string, unknown> | null;
  attempts: number;
  dispatches: number;
  errorCode: string | null;
};

/**
 * The structured fields of every generation job log line (D-147): which job, of which type, for which article, run by
 * which flow run, on which model, how often retried. Never a prompt or article text. In Loki only the collector's
 * allow-listed fields remain (docs/OBSERVABILITY.md); the full line is in the pod's stdout (kubectl logs).
 */
export function jobLog(j: JobLike, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const backend = (j.backend ?? {}) as { alias?: string; model?: string };
  return {
    jobId: j.id,
    jobType: jobTypeOf(j),
    flow: j.flow ?? (j.mode === "direct" ? "direct" : null),
    runId: j.runId?.replace(SUPERSEDED, "") ?? null,
    articleId: j.postId ?? (j.pageSlug ? `page:${j.pageSlug}` : null),
    userId: j.userId,
    modelAlias: backend.alias ?? null,
    resolvedModel: backend.model ?? null,
    status: j.status,
    retryCount: Math.max(0, j.attempts - 1) + Math.max(0, j.dispatches - 1),
    ...(j.errorCode ? { errorCode: j.errorCode } : {}),
    ...extra,
  };
}
