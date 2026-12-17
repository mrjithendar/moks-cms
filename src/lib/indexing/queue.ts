import { runtimeEnv } from "@/lib/runtime-env";
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { enqueue } from "../jobs";
import { log } from "../log";
import { recordIndexingQuotaDeferred, recordIndexingReceipt } from "../metrics";
import { PostError } from "../posts";
import { allowedHosts } from "../seo-intel/crawler";
import { siteOrigin } from "../seo-intel/urls";
import { backoffMs, indexingConfig, PROVIDERS, type IndexingConfig, type Provider } from "./config";
import { checkEligibility, exclusionCounts, loadSnapshot, PRIVATE_PATH, publicExclusion, type ExcludedUrl, type Snapshot } from "./eligibility";
import { defaultAdapter, type ProviderAdapter, type ProviderAnswer } from "./providers";
import { getProtectionSettings } from "./settings";

/**
 * KAN-221 (D-426): the approval-gated search engine submission queue.
 *
 * request  → every candidate URL is checked (eligibility.ts); eligible ones become `pending_approval` rows, one per
 *            provider, deduplicated on (provider, URL, content revision); exclusions are returned with their reason.
 * approve  → an admin, signed in as themselves, approves rows: `approved_by` / `approved_at` are recorded (a CHECK in
 *            the database refuses any other way to reach a sendable state) and the action is audit-logged.
 * process  → the `seo_submit` job (payload kind "indexing") sends approved rows that are due: re-checked for
 *            eligibility, within each provider's rolling 24-hour quota, one batch per provider. Every answer is a
 *            receipt (`seo_indexing_receipt`); 429 and 5xx back off exponentially (Retry-After respected) up to the
 *            attempt limit; 400/403/422 are final. A provider's acceptance makes a row `submitted`, never indexed:
 *            only Search Console or Bing URL inspection writes `seo_indexing_status` (recordIndexingObservation).
 * pause    → Settings switch or INDEXING_SUBMISSIONS_PAUSED=true: nothing is sent; nothing is lost.
 */
export const JOB_PAYLOAD_KIND = "indexing";
const SUBMIT_JOB_KIND = "seo_submit";
const SYSTEM = "system";

type Who = { id: string | null; label: string; role?: string };
type Env = Record<string, string | undefined>;

export type SubmissionRow = {
  id: string;
  url: string;
  path: string;
  provider: Provider;
  revision: string;
  reason: string;
  status: string;
  requestedBy: string;
  requestedAt: string;
  approvedBy: string | null;
  approvedAt: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  submittedAt: string | null;
  cancelledReason: string | null;
};

const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(String(v)).toISOString());
function toRow(r: Record<string, unknown>): SubmissionRow {
  return {
    id: String(r.id),
    url: String(r.url),
    path: String(r.path),
    provider: r.provider as Provider,
    revision: String(r.revision),
    reason: String(r.reason),
    status: String(r.status),
    requestedBy: String(r.requested_by),
    requestedAt: iso(r.requested_at)!,
    approvedBy: (r.approved_by as string | null) ?? null,
    approvedAt: iso(r.approved_at),
    attempts: Number(r.attempts),
    nextAttemptAt: iso(r.next_attempt_at),
    lastHttpStatus: r.last_http_status === null || r.last_http_status === undefined ? null : Number(r.last_http_status),
    lastError: (r.last_error as string | null) ?? null,
    submittedAt: iso(r.submitted_at),
    cancelledReason: (r.cancelled_reason as string | null) ?? null,
  };
}

// --- Request ---------------------------------------------------------------------------------------------------

export type RequestInput = { urls: string[]; providers?: Provider[]; reason?: string };
export type RequestResult = {
  queued: SubmissionRow[];
  deduplicated: { url: string; provider: Provider; existingId: string; status: string }[];
  excluded: ExcludedUrl[];
  providersSkipped: { provider: Provider; why: string }[];
};

/** Which providers can take a request now (configured); the others are named with why. */
export async function providerReadiness(cfg: IndexingConfig): Promise<Record<Provider, { configured: boolean; why: string | null }>> {
  const { indexNowKey } = await import("../indexnow-key");
  const key = await indexNowKey();
  return {
    indexnow: { configured: Boolean(key), why: key ? null : "IndexNow is off (Settings → AI & SEO → IndexNow)." },
    bing: { configured: cfg.bingConfigured, why: cfg.bingConfigured ? null : "Bing Webmaster is not configured (BING_WEBMASTER_API_KEY; requires manual configuration)." },
  };
}

export async function requestSubmissions(db: Db, who: Who, input: RequestInput, deps: { snapshot?: Snapshot; env?: Env; now?: Date; ready?: Record<Provider, { configured: boolean; why: string | null }> } = {}): Promise<RequestResult> {
  const now = deps.now ?? new Date();
  const cfg = indexingConfig(await runtimeEnv(deps.env));
  const ready = deps.ready ?? (await providerReadiness(cfg));
  const wanted = [...new Set(input.providers?.length ? input.providers : PROVIDERS.filter((p) => ready[p].configured))];
  const providersSkipped = wanted.filter((p) => !ready[p].configured).map((p) => ({ provider: p, why: ready[p].why ?? "Not configured." }));
  const providers = wanted.filter((p) => ready[p].configured);
  const snap = deps.snapshot ?? (await loadSnapshot(db));
  const { eligible, excluded } = checkEligibility(input.urls, snap, now);
  const reason = (input.reason ?? "manual").slice(0, 40);
  const queued: SubmissionRow[] = [];
  const deduplicated: RequestResult["deduplicated"] = [];
  for (const e of eligible) {
    for (const provider of providers) {
      const [dup] = rowsOf<{ id: string; status: string }>(await db.execute(sql`select id, status from seo_indexing_submission where provider = ${provider} and url = ${e.url} and revision = ${e.revision} and status <> 'cancelled' limit 1`));
      if (dup) {
        deduplicated.push({ url: e.url, provider, existingId: dup.id, status: dup.status });
        continue;
      }
      const [row] = rowsOf<Record<string, unknown>>(
        await db.execute(sql`
          insert into seo_indexing_submission (url, path, provider, revision, article_id, reason, requested_by, requested_at)
          values (${e.url}, ${e.path}, ${provider}, ${e.revision}, ${e.articleId}, ${reason}, ${who.label}, ${now.toISOString()})
          on conflict do nothing
          returning *`),
      );
      if (row) queued.push(toRow(row));
      else deduplicated.push({ url: e.url, provider, existingId: "", status: "pending_approval" });
    }
  }
  await audit(who, "seo.indexing.requested", undefined, { reason, providers, queued: queued.length, deduplicated: deduplicated.length, excluded: exclusionCounts(excluded), providersSkipped: providersSkipped.map((p) => p.provider) });
  return { queued, deduplicated, excluded: excluded.map(publicExclusion), providersSkipped };
}

// --- Approve / cancel --------------------------------------------------------------------------------------------

export async function approveSubmissions(db: Db, actor: { id: string; role: string; label: string }, ids: string[], deps: { now?: Date; enqueueJob?: typeof enqueue } = {}): Promise<{ approved: number }> {
  if (actor.role !== "admin") throw new PostError("Only an admin can approve search engine submissions.", 403);
  const now = deps.now ?? new Date();
  const list = `{${[...new Set(ids)].join(",")}}`;
  const rows = rowsOf<{ id: string; url: string; provider: string }>(
    await db.execute(sql`
      update seo_indexing_submission set status = 'approved', approved_by = ${actor.label}, approved_at = ${now.toISOString()}, next_attempt_at = ${now.toISOString()}
      where id = any(${list}::uuid[]) and status = 'pending_approval'
      returning id, url, provider`),
  );
  if (!rows.length) return { approved: 0 };
  await audit(actor, "seo.indexing.approved", undefined, { count: rows.length, submissions: rows.map((r) => ({ id: r.id, url: r.url, provider: r.provider })) }, { severity: "notice" });
  await (deps.enqueueJob ?? enqueue)(SUBMIT_JOB_KIND, { kind: JOB_PAYLOAD_KIND }, { dedupeKey: `seo_submit:indexing:${now.toISOString()}`, runAt: now, maxAttempts: 3 }).catch((err) => log.warn("could not queue the indexing submission job", { err }));
  return { approved: rows.length };
}

export async function cancelSubmissions(db: Db, actor: { id: string; role: string; label: string }, ids: string[], why = "cancelled by an admin", now = new Date()): Promise<{ cancelled: number }> {
  if (actor.role !== "admin") throw new PostError("Only an admin can cancel search engine submissions.", 403);
  const list = `{${[...new Set(ids)].join(",")}}`;
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_indexing_submission set status = 'cancelled', cancelled_by = ${actor.label}, cancelled_at = ${now.toISOString()}, cancelled_reason = ${why.slice(0, 200)}
      where id = any(${list}::uuid[]) and status in ('pending_approval', 'approved', 'retry')
      returning id`),
  );
  if (rows.length) await audit(actor, "seo.indexing.cancelled", undefined, { count: rows.length, ids: rows.map((r) => r.id), why: why.slice(0, 200) });
  return { cancelled: rows.length };
}

// --- Process -----------------------------------------------------------------------------------------------------

export type ProcessDeps = { env?: Env; now?: Date; snapshot?: Snapshot; adapters?: Partial<Record<Provider, ProviderAdapter | null>>; fetchImpl?: typeof fetch; enqueueJob?: typeof enqueue };
export type ProviderOutcome = { provider: Provider; sent: number; accepted: number; retry: number; failed: number; rejected: number; cancelled: number; deferredForQuota: number; skipped?: string };
export type ProcessResult = { paused: boolean; sendingEnabled: boolean; providers: ProviderOutcome[]; nextRunAt: string | null };

type Outcome = "accepted" | "rejected" | "throttled" | "error";
export function classify(status: number | null): Outcome {
  if (status === 200 || status === 202) return "accepted";
  if (status === 429) return "throttled";
  if (status === null || status === 0 || status >= 500) return "error";
  return "rejected";
}

/** Defence in depth: nothing but this site's public URLs is ever handed to a provider. */
function outboundSafe(url: string, origin: URL): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && allowedHosts(origin).has(u.hostname.toLowerCase()) && !PRIVATE_PATH.test(u.pathname.toLowerCase());
  } catch {
    return false;
  }
}

async function usedInWindow(db: Db, provider: Provider, now: Date): Promise<{ used: number; oldest: Date | null }> {
  const since = new Date(now.getTime() - 86_400_000).toISOString();
  const [r] = rowsOf<{ n: number; oldest: string | null }>(await db.execute(sql`select count(*)::int as n, min(received_at) as oldest from seo_indexing_receipt where provider = ${provider} and received_at > ${since}`));
  return { used: Number(r?.n ?? 0), oldest: r?.oldest ? new Date(String(r.oldest)) : null };
}

export async function processIndexingQueue(db: Db, deps: ProcessDeps = {}): Promise<ProcessResult> {
  const now = deps.now ?? new Date();
  const env = await runtimeEnv(deps.env, { fresh: true });
  const cfg = indexingConfig(env);
  const settings = await getProtectionSettings(db);
  const paused = settings.paused || cfg.pausedByEnv;
  const result: ProcessResult = { paused, sendingEnabled: cfg.sendingEnabled, providers: [], nextRunAt: null };
  if (paused || !cfg.sendingEnabled) return result;
  const origin = deps.snapshot?.origin ?? siteOrigin(env);
  let snap: Snapshot | null = deps.snapshot ?? null;
  for (const provider of PROVIDERS) {
    const o: ProviderOutcome = { provider, sent: 0, accepted: 0, retry: 0, failed: 0, rejected: 0, cancelled: 0, deferredForQuota: 0 };
    result.providers.push(o);
    const p = cfg.providers[provider];
    const due = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        select * from seo_indexing_submission
        where provider = ${provider} and status in ('approved', 'retry') and approved_by is not null and approved_at is not null
          and (next_attempt_at is null or next_attempt_at <= ${now.toISOString()})
        order by approved_at, requested_at limit ${p.batchSize}`),
    ).map(toRow);
    if (!due.length) continue;
    const adapter = deps.adapters && provider in deps.adapters ? deps.adapters[provider]! : await defaultAdapter(provider, cfg, origin, env, deps.fetchImpl);
    if (!adapter) {
      o.skipped = "not configured";
      continue;
    }
    // Eligibility again, right before sending: a page unpublished, trashed, noindexed or redirected since approval stays home.
    snap ??= await loadSnapshot(db, { origin });
    const sendable: SubmissionRow[] = [];
    for (const row of due) {
      const check = checkEligibility([row.url], snap, now);
      const ok = check.eligible[0];
      if (!ok || !outboundSafe(ok.url, origin)) {
        const why = check.excluded[0]?.reason ?? "private";
        await db.execute(sql`update seo_indexing_submission set status = 'cancelled', cancelled_by = ${SYSTEM}, cancelled_at = ${now.toISOString()}, cancelled_reason = ${`No longer eligible: ${why}.`} where id = ${row.id}`);
        o.cancelled++;
        continue;
      }
      sendable.push(row);
    }
    if (!sendable.length) continue;
    // Quota: a rolling 24 hours of receipts per provider; what does not fit waits until the window frees up.
    const { used, oldest } = await usedInWindow(db, provider, now);
    const remaining = Math.max(0, p.dailyQuota - used);
    const batch = sendable.slice(0, remaining);
    const waiting = sendable.slice(remaining);
    if (waiting.length) {
      const freeAt = new Date(Math.max(now.getTime() + 60_000, (oldest ?? now).getTime() + 86_400_000)).toISOString();
      await db.execute(sql`update seo_indexing_submission set next_attempt_at = ${freeAt}, last_error = ${`Daily quota of ${p.dailyQuota} reached; waits until the window frees up.`} where id = any(${`{${waiting.map((w) => w.id).join(",")}}`}::uuid[])`);
      o.deferredForQuota = waiting.length;
      recordIndexingQuotaDeferred(provider, waiting.length);
    }
    if (!batch.length) continue;
    const ids = `{${batch.map((b) => b.id).join(",")}}`;
    await db.execute(sql`update seo_indexing_submission set status = 'sending', attempts = attempts + 1 where id = any(${ids}::uuid[])`);
    let ans: ProviderAnswer;
    try {
      ans = await adapter.send(batch.map((b) => b.url));
    } catch (e) {
      ans = { status: 0, retryAfterMs: null, detail: `Network error: ${(e as Error).message}`.slice(0, 200) };
    }
    const outcome = classify(ans.status);
    o.sent = batch.length;
    for (const b of batch) {
      await db.execute(sql`insert into seo_indexing_receipt (submission_id, provider, url, http_status, outcome, detail, received_at) values (${b.id}, ${provider}, ${b.url}, ${ans.status || null}, ${outcome}, ${ans.detail || null}, ${now.toISOString()})`);
    }
    recordIndexingReceipt(provider, outcome, batch.length);
    const code = ans.status || null;
    if (outcome === "accepted") {
      await db.execute(sql`update seo_indexing_submission set status = 'submitted', submitted_at = ${now.toISOString()}, last_http_status = ${code}, last_error = null, next_attempt_at = null where id = any(${ids}::uuid[])`);
      o.accepted = batch.length;
    } else if (outcome === "rejected") {
      await db.execute(sql`update seo_indexing_submission set status = 'rejected', last_http_status = ${code}, last_error = ${`Rejected by ${provider} (HTTP ${ans.status}); not retried.`}, next_attempt_at = null where id = any(${ids}::uuid[])`);
      o.rejected = batch.length;
    } else {
      for (const b of batch) {
        const attempts = b.attempts + 1;
        const err = outcome === "throttled" ? `Throttled (HTTP 429).` : ans.status ? `HTTP ${ans.status}.` : ans.detail;
        if (attempts >= cfg.maxAttempts) {
          await db.execute(sql`update seo_indexing_submission set status = 'failed', last_http_status = ${code}, last_error = ${`${err} Gave up after ${attempts} attempts.`.slice(0, 300)}, next_attempt_at = null where id = ${b.id}`);
          o.failed++;
        } else {
          const at = new Date(now.getTime() + backoffMs(attempts, cfg, ans.retryAfterMs)).toISOString();
          await db.execute(sql`update seo_indexing_submission set status = 'retry', last_http_status = ${code}, last_error = ${`${err} Retrying.`.slice(0, 300)}, next_attempt_at = ${at} where id = ${b.id}`);
          o.retry++;
        }
      }
    }
    log.info("indexing submission batch", { operation: "seo_indexing_submit", provider, outcome, count: batch.length });
  }
  const [next] = rowsOf<{ at: string | null }>(await db.execute(sql`select min(next_attempt_at) as at from seo_indexing_submission where status in ('approved', 'retry')`));
  if (next?.at) {
    const at = new Date(String(next.at));
    result.nextRunAt = at.toISOString();
    await (deps.enqueueJob ?? enqueue)(SUBMIT_JOB_KIND, { kind: JOB_PAYLOAD_KIND }, { dedupeKey: `seo_submit:indexing:${at.toISOString()}`, runAt: at, maxAttempts: 3 }).catch(() => false);
  }
  const touched = result.providers.filter((p) => p.sent || p.cancelled || p.deferredForQuota);
  if (touched.length) await audit({ id: null, label: "seo-submit" }, "seo.indexing.processed", undefined, { providers: touched });
  return result;
}

// --- Indexing state: Search Console / Bing URL inspection only ---------------------------------------------------

export const INDEXING_SOURCES = ["search_console", "bing_url_inspection"] as const;
export type IndexingSource = (typeof INDEXING_SOURCES)[number];
export type IndexingState = "indexed" | "not_indexed" | "unknown";

/** Record what an inspection observed. A submission receipt is not an inspection: any other source is refused. */
export async function recordIndexingObservation(db: Db, o: { url: string; source: IndexingSource; state: IndexingState; detail?: Record<string, unknown>; checkedAt?: Date }): Promise<void> {
  if (!(INDEXING_SOURCES as readonly string[]).includes(o.source)) throw new PostError("Only Search Console or Bing URL inspection can set a page's indexing state.", 400);
  if (!["indexed", "not_indexed", "unknown"].includes(o.state)) throw new PostError("Unknown indexing state.", 400);
  const at = (o.checkedAt ?? new Date()).toISOString();
  await db.execute(sql`
    insert into seo_indexing_status (url, source, state, detail, checked_at) values (${o.url}, ${o.source}, ${o.state}, ${JSON.stringify(o.detail ?? {})}::jsonb, ${at})
    on conflict (url, source) do update set state = excluded.state, detail = excluded.detail, checked_at = excluded.checked_at`);
}

/** Search Console's URL Inspection verdict as an indexing state (PASS: indexed; FAIL / NEUTRAL: not indexed). */
export function stateFromInspection(verdict: string | undefined): IndexingState {
  if (verdict === "PASS") return "indexed";
  if (verdict === "FAIL" || verdict === "NEUTRAL" || verdict === "PARTIAL") return "not_indexed";
  return "unknown";
}

/** The latest observed state of a URL, from any inspection source; "unknown" when none has looked. */
export async function indexingStateOf(db: Db, url: string): Promise<{ state: IndexingState; source: IndexingSource | null; checkedAt: string | null }> {
  const [r] = rowsOf<{ state: IndexingState; source: IndexingSource; checked_at: string }>(await db.execute(sql`select state, source, checked_at from seo_indexing_status where url = ${url} order by checked_at desc limit 1`));
  return r ? { state: r.state, source: r.source, checkedAt: iso(r.checked_at) } : { state: "unknown", source: null, checkedAt: null };
}

// --- Read model ---------------------------------------------------------------------------------------------------

export type Receipt = { id: string; submissionId: string; provider: Provider; url: string; httpStatus: number | null; outcome: string; detail: string | null; receivedAt: string };
export type IndexingOverview = {
  counts: Record<string, number>;
  pending: SubmissionRow[];
  active: SubmissionRow[];
  recent: SubmissionRow[];
  receipts: Receipt[];
  states: Record<IndexingState, number>;
  quota: Record<Provider, { dailyQuota: number; usedLast24h: number }>;
};

export async function indexingOverview(db?: Db, given?: Env, now = new Date()): Promise<IndexingOverview> {
  const d = db ?? (await getDb());
  const cfg = indexingConfig(await runtimeEnv(given));
  const counts = Object.fromEntries(rowsOf<{ status: string; n: number }>(await d.execute(sql`select status, count(*)::int as n from seo_indexing_submission group by status`)).map((r) => [r.status, Number(r.n)]));
  const list = async (where: ReturnType<typeof sql>, order: ReturnType<typeof sql>, limit: number) => rowsOf<Record<string, unknown>>(await d.execute(sql`select * from seo_indexing_submission where ${where} order by ${order} limit ${limit}`)).map(toRow);
  const receipts = rowsOf<Record<string, unknown>>(await d.execute(sql`select * from seo_indexing_receipt order by received_at desc limit 20`)).map((r) => ({
    id: String(r.id),
    submissionId: String(r.submission_id),
    provider: r.provider as Provider,
    url: String(r.url),
    httpStatus: r.http_status === null ? null : Number(r.http_status),
    outcome: String(r.outcome),
    detail: (r.detail as string | null) ?? null,
    receivedAt: iso(r.received_at)!,
  }));
  const stateRows = rowsOf<{ state: IndexingState; n: number }>(await d.execute(sql`select state, count(distinct url)::int as n from seo_indexing_status group by state`));
  const quota = {} as IndexingOverview["quota"];
  for (const p of PROVIDERS) quota[p] = { dailyQuota: cfg.providers[p].dailyQuota, usedLast24h: (await usedInWindow(d, p, now)).used };
  return {
    counts,
    pending: await list(sql`status = 'pending_approval'`, sql`requested_at`, 50),
    active: await list(sql`status in ('approved', 'sending', 'retry')`, sql`next_attempt_at nulls first`, 50),
    recent: await list(sql`status in ('submitted', 'rejected', 'failed', 'cancelled')`, sql`coalesce(submitted_at, cancelled_at, requested_at) desc`, 20),
    receipts,
    states: { indexed: 0, not_indexed: 0, unknown: 0, ...Object.fromEntries(stateRows.map((r) => [r.state, Number(r.n)])) },
    quota,
  };
}

/** The job handler's entry (seo-intel/submission.ts submissionJobHandler, payload kind "indexing"). */
export async function indexingJobHandler(): Promise<void> {
  await processIndexingQueue(await getDb());
}
