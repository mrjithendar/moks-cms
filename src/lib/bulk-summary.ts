import type { ActionResult } from "./admin";

/**
 * The summary of a bulk action (D-192): done, queued (a calendar post that waits only for images, checks or its draft;
 * it publishes by itself once they clear) and failed, each counted on its own.
 */
export function bulkSummary(total: number, queued: string[], failures: string[]): ActionResult {
  const done = total - queued.length - failures.length;
  if (!queued.length && !failures.length) return { ok: true, message: `${total} updated.` };
  const words = [`${done} done`, ...(queued.length ? [`${queued.length} queued (waiting)`] : []), ...(failures.length ? [`${failures.length} failed`] : [])].join(", ");
  if (!failures.length) return { ok: true, message: `${words}. ${queued.join(" ")}`.trim() };
  return { ok: false, error: `${words}.`, issues: [...failures, ...queued] };
}

