import { submissionEnabled } from "../seo-intel/settings";

/**
 * KAN-221 (D-426): configuration of the approval-gated submission queue, read from the environment. Names only leave
 * this module (never a key's value): `bingKeyName` is shown in the admin, `bingApiKey()` is read only by the adapter.
 *
 * - Sending at all follows the existing kill switch SEO_SUBMISSION_ENABLED (unset: on only in production).
 * - INDEXING_SUBMISSIONS_PAUSED=true pauses every send whatever the admin setting says (rollback switch).
 * - IndexNow is on when an IndexNow key exists (Settings → AI & SEO → IndexNow, or INDEXNOW_KEY), as today.
 * - Bing Webmaster URL Submission is OFF unless BING_WEBMASTER_API_KEY is set (requires manual configuration).
 * - Daily quotas (rolling 24 hours) per provider: INDEXNOW_DAILY_QUOTA (default 1000), BING_WEBMASTER_DAILY_QUOTA
 *   (default 10; set it to the quota Bing Webmaster Tools shows for the site).
 */
export const PROVIDERS = ["indexnow", "bing"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const PROVIDER_LABEL: Record<Provider, string> = { indexnow: "IndexNow", bing: "Bing Webmaster" };

export const BING_KEY_ENV = "BING_WEBMASTER_API_KEY";
const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
const BING_ENDPOINT = "https://ssl.bing.com/webmaster/api.svc/json/SubmitUrlBatch";

type Env = Record<string, string | undefined>;

const int = (v: string | undefined, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && v?.trim() ? Math.min(max, Math.max(min, Math.floor(n))) : def;
};
const on = (v: string | undefined) => ["1", "true", "on", "yes"].includes((v ?? "").trim().toLowerCase());

export type IndexingConfig = {
  /** SEO_SUBMISSION_ENABLED (unset: production only). Off: nothing is sent, approved rows wait. */
  sendingEnabled: boolean;
  pausedByEnv: boolean;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  providers: Record<Provider, { endpoint: string; dailyQuota: number; batchSize: number }>;
  /** Whether BING_WEBMASTER_API_KEY is set (its value never leaves bingApiKey()). */
  bingConfigured: boolean;
};

export function indexingConfig(env: Env = process.env): IndexingConfig {
  return {
    sendingEnabled: submissionEnabled(env),
    pausedByEnv: on(env.INDEXING_SUBMISSIONS_PAUSED),
    maxAttempts: int(env.INDEXING_MAX_ATTEMPTS, 6, 1, 20),
    backoffBaseMs: 60_000,
    backoffMaxMs: 6 * 3_600_000,
    providers: {
      indexnow: { endpoint: env.INDEXNOW_ENDPOINT?.trim() || INDEXNOW_ENDPOINT, dailyQuota: int(env.INDEXNOW_DAILY_QUOTA, 1000, 0, 10_000), batchSize: 500 },
      bing: { endpoint: env.BING_WEBMASTER_ENDPOINT?.trim() || BING_ENDPOINT, dailyQuota: int(env.BING_WEBMASTER_DAILY_QUOTA, 10, 0, 10_000), batchSize: 100 },
    },
    bingConfigured: Boolean(env[BING_KEY_ENV]?.trim()),
  };
}

/** The Bing Webmaster API key, for the adapter only. */
export function bingApiKey(env: Env = process.env): string | null {
  return env[BING_KEY_ENV]?.trim() || null;
}

/**
 * Exponential backoff for a throttled or failed send: base × 2^(attempt − 1), capped, and never sooner than the
 * provider's Retry-After.
 */
export function backoffMs(attempt: number, cfg: Pick<IndexingConfig, "backoffBaseMs" | "backoffMaxMs">, retryAfterMs: number | null = null): number {
  const exp = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** Math.max(0, attempt - 1));
  return Math.max(exp, Math.min(retryAfterMs ?? 0, cfg.backoffMaxMs * 4));
}
