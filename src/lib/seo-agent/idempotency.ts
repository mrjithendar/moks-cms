import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";

/**
 * Step idempotency for the SEO agent's callbacks (D-184, docs/seo/EXECUTION.md "Step idempotency", migration 0081).
 *
 * A callback request with an `Idempotency-Key` header is done once per route and key. The first request does the work
 * and its 2xx answer is kept; a later request with the same key gets that answer back without doing the work again.
 * The agent sends a key only for a side effect that one run must do once (a notification, a search-engine submission:
 * seo-agent SeoFlow.once), built from the run id, so a retried attempt of the same run (D-176) does not repeat it while
 * a new run does. A request without a key works exactly as before.
 *
 * - A second request while the first is still running is told to wait (425, which the agent retries).
 * - A request still marked running after IN_PROGRESS_STALE_MS belongs to a process that died: the next one takes over.
 * - An answer other than 2xx is not kept, so the next request does the work again.
 * - An answer over MAX_STORED_BYTES is not kept either (the work is done; a repeat does it again) and is logged.
 * - The same key with a different body is answered from the first request, and logged: the key names the side effect.
 */

/** Longer than the agent's longest callback timeout (900 s for /jobs/run, seo-agent app/webapp.py). */
export const IN_PROGRESS_STALE_MS = 15 * 60_000;
export const MAX_STORED_BYTES = 1_000_000;
const KEY = /^[\x21-\x7e]{1,200}$/;

export type Answer = { status: number; body: unknown };

export function requestHash(method: string, path: string, body: unknown): string {
  return createHash("sha256")
    .update(`${method} ${path}\n${JSON.stringify(body ?? null)}`)
    .digest("hex");
}

export function validKey(key: string | undefined): key is string {
  return typeof key === "string" && KEY.test(key);
}

/**
 * Runs `work` once for (route, key). `route` is the route pattern ("POST /reports/:id/notify"); `hash` the request's
 * (requestHash). Returns the answer and whether it was replayed.
 */
export async function onceFor(db: Db, opts: { route: string; key: string; hash: string; runId?: string | null }, work: () => Promise<Answer>): Promise<Answer & { replayed: boolean }> {
  const staleBefore = new Date(Date.now() - IN_PROGRESS_STALE_MS).toISOString();
  let claimed: { route: string } | undefined;
  try {
    [claimed] = rowsOf<{ route: string }>(
      await db.execute(sql`
        insert into seo_callback_requests (route, key, request_hash, run_id) values (${opts.route}, ${opts.key}, ${opts.hash}, ${opts.runId ?? null})
        on conflict (route, key) do update set request_hash = excluded.request_hash, run_id = excluded.run_id, started_at = now()
          where seo_callback_requests.status = 'in_progress' and seo_callback_requests.started_at < ${staleBefore}::timestamptz
        returning route`),
    );
  } catch (err) {
    // The table is not there (migration 0081 not applied) or the database refused: do the work as before, unrecorded.
    log.warn("callback idempotency unavailable; handled without a key record", { operation: "seo_agent_callback_idempotency", route: opts.route, err });
    return { ...(await work()), replayed: false };
  }
  if (!claimed) {
    const [row] = rowsOf<{ status: string; request_hash: string; response_status: number | null; response: unknown }>(
      await db.execute(sql`select status, request_hash, response_status, response from seo_callback_requests where route = ${opts.route} and key = ${opts.key}`),
    );
    if (row?.status === "done") {
      if (row.request_hash !== opts.hash) log.warn("idempotency key reused with a different request; answered from the first", { operation: "seo_agent_callback_idempotency", route: opts.route, runId: opts.runId ?? undefined });
      return { status: row.response_status ?? 200, body: row.response, replayed: true };
    }
    if (row) return { status: 425, body: { error: "The same request is still being handled; try again shortly.", code: "in_progress" }, replayed: false };
    // Removed between the insert and the read (the retention job, a rollback): do the work without a record.
    return { ...(await work()), replayed: false };
  }
  let answer: Answer;
  try {
    answer = await work();
  } catch (e) {
    await db.execute(sql`delete from seo_callback_requests where route = ${opts.route} and key = ${opts.key} and status = 'in_progress'`);
    throw e;
  }
  const size = answer.body === undefined ? 0 : Buffer.byteLength(JSON.stringify(answer.body));
  try {
    if (answer.status >= 200 && answer.status < 300 && size <= MAX_STORED_BYTES) {
      await db.execute(sql`
        update seo_callback_requests set status = 'done', response_status = ${answer.status}, response = ${JSON.stringify(answer.body ?? null)}::jsonb, finished_at = now()
        where route = ${opts.route} and key = ${opts.key}`);
    } else {
      if (size > MAX_STORED_BYTES) log.warn("callback answer too large to keep for its idempotency key; a repeat does the work again", { operation: "seo_agent_callback_idempotency", route: opts.route, bytes: size });
      await db.execute(sql`delete from seo_callback_requests where route = ${opts.route} and key = ${opts.key}`);
    }
  } catch (err) {
    // The work is done and its answer goes back; the record stays "in progress" and is taken over after IN_PROGRESS_STALE_MS.
    log.warn("callback answer not recorded for its idempotency key", { operation: "seo_agent_callback_idempotency", route: opts.route, err });
  }
  return { ...answer, replayed: false };
}

/** The retention job: keys go with the run history's log lines (Run history → log retention). */
export async function purgeCallbackKeys(db: Db, before: Date): Promise<number> {
  const [r] = rowsOf<{ n: number }>(await db.execute(sql`with d as (delete from seo_callback_requests where started_at < ${before.toISOString()}::timestamptz returning 1) select count(*)::int as n from d`));
  return Number(r?.n ?? 0);
}
