import { indexNowKey } from "../indexnow-key";
import { indexNowPayload } from "../seo-intel/submission";
import { bingApiKey, type IndexingConfig, type Provider } from "./config";

/**
 * KAN-221 (D-426): search engine submission adapters. Each sends one batch of URLs and returns the provider's answer
 * as it came (status, Retry-After, a short detail); the queue decides what it means. A provider's acceptance (HTTP 200
 * or 202) is a receipt that it received the URLs, never that a page is indexed.
 *
 * - IndexNow (existing integration, reused): the payload of `indexNowPayload` (seo-intel/submission.ts) and the key
 *   from Settings → AI & SEO → IndexNow or INDEXNOW_KEY.
 * - Bing Webmaster URL Submission API (`SubmitUrlBatch`, JSON, `apikey` query parameter): OFF unless
 *   BING_WEBMASTER_API_KEY is set. Requires manual configuration; not exercised against Bing from this repository.
 */
export type ProviderAnswer = { status: number; retryAfterMs: number | null; detail: string };
export type ProviderAdapter = { provider: Provider; send: (urls: string[]) => Promise<ProviderAnswer> };

/** Retry-After as seconds or an HTTP date; null when absent or unreadable. */
export function retryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const s = Number(value.trim());
  if (Number.isFinite(s) && s >= 0) return Math.round(s * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

async function answer(res: Response, secret: string | null): Promise<ProviderAnswer> {
  let text = "";
  try {
    text = (await res.text()).slice(0, 300);
  } catch {
    text = "";
  }
  if (secret) text = text.split(secret).join("[redacted]");
  return { status: res.status, retryAfterMs: retryAfterMs(res.headers.get("retry-after")), detail: text.replace(/\s+/g, " ").trim().slice(0, 200) };
}

export function indexNowAdapter(o: { key: string; host: string; endpoint: string; fetchImpl?: typeof fetch }): ProviderAdapter {
  return {
    provider: "indexnow",
    send: async (urls) => {
      const res = await (o.fetchImpl ?? fetch)(o.endpoint, { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(indexNowPayload(urls, o.key, o.host)), signal: AbortSignal.timeout(15_000) });
      return answer(res, null);
    },
  };
}

export function bingAdapter(o: { apiKey: string; siteUrl: string; endpoint: string; fetchImpl?: typeof fetch }): ProviderAdapter {
  return {
    provider: "bing",
    send: async (urls) => {
      const url = `${o.endpoint}?apikey=${encodeURIComponent(o.apiKey)}`;
      const res = await (o.fetchImpl ?? fetch)(url, { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ siteUrl: o.siteUrl, urlList: urls }), signal: AbortSignal.timeout(15_000) });
      return answer(res, o.apiKey);
    },
  };
}

/** The configured adapter for a provider, or null when it is not configured (nothing is sent; rows wait). */
export async function defaultAdapter(provider: Provider, cfg: IndexingConfig, origin: URL, env: Record<string, string | undefined> = process.env, fetchImpl?: typeof fetch): Promise<ProviderAdapter | null> {
  if (provider === "indexnow") {
    const key = await indexNowKey();
    return key ? indexNowAdapter({ key, host: origin.host, endpoint: cfg.providers.indexnow.endpoint, fetchImpl }) : null;
  }
  const apiKey = bingApiKey(env);
  return apiKey ? bingAdapter({ apiKey, siteUrl: origin.origin, endpoint: cfg.providers.bing.endpoint, fetchImpl }) : null;
}
