import { campaignHtml, createCampaign, createStaticSegment, findCampaigns, listMembers, MailchimpError, memberHash, sendCampaign, setCampaignContent, type MemberStatus } from "../follow/mailchimp";
import { mailchimpConfig } from "../follow/config";
import { credential, type DistChannel } from "./config";
import type { Media } from "./channels";

/**
 * KAN-224 (D-429): one adapter per channel. The store calls `send` once per claimed delivery with its idempotency key,
 * `lookup` (where the provider can answer it) to reconcile a send whose outcome is unknown, and, for the newsletter,
 * `recipients` so consent and suppression are applied before anything goes out.
 *
 * The real adapters below are implemented over plain fetch and are used only when DISTRIBUTION_LIVE_ADAPTERS=true and
 * the channel's credentials are set (config.ts). They have not been called against the providers from this repository;
 * tests use fakes. No adapter logs or returns a credential or a recipient address.
 */
export type SendInput = {
  deliveryId: string;
  idempotencyKey: string;
  channel: DistChannel;
  audience: string;
  account: string;
  title: string | null;
  body: string;
  link: string;
  media: Media | null;
  siteName: string;
  /** Newsletter only: the addresses that passed consent and suppression (in memory, never stored). */
  recipients?: string[];
};

export type SendOutcome =
  | { kind: "sent"; providerRef: string | null; providerUrl: string | null; httpStatus?: number; detail?: Record<string, unknown> }
  /** Refused for now (HTTP 429): nothing went out; retried after a wait. */
  | { kind: "throttled"; retryAfterMs: number | null; httpStatus?: number; detail: string }
  /** The outcome is unknown (timeout, 5xx, connection lost): it may have gone out. Never retried before reconciliation. */
  | { kind: "ambiguous"; httpStatus?: number; detail: string }
  /** The credential was refused or expired (HTTP 401): the channel is parked until it is fixed. */
  | { kind: "credentials"; httpStatus?: number; detail: string }
  /** Refused for good (other 4xx). */
  | { kind: "rejected"; httpStatus?: number; detail: string };

export type LookupOutcome = { kind: "found"; providerRef: string | null; providerUrl: string | null } | { kind: "not_found" } | { kind: "unknown"; detail: string };

export type Recipient = { address: string; hash: string; status: MemberStatus };

export type ChannelAdapter = {
  channel: DistChannel;
  send(input: SendInput, signal: AbortSignal): Promise<SendOutcome>;
  /** Whether a delivery with this key reached the provider. Absent: only a person can reconcile it. */
  lookup?(input: Pick<SendInput, "idempotencyKey" | "audience" | "account">): Promise<LookupOutcome>;
  /** Newsletter: the audience's members and their consent status. */
  recipients?(): Promise<Recipient[]>;
};

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

/** What an HTTP answer to a send means. 5xx is ambiguous: a provider may have accepted a post before failing. */
export function classifyHttp(status: number, detail: string, retryAfterMs: number | null = null): Exclude<SendOutcome, { kind: "sent" }> | null {
  if (status >= 200 && status < 300) return null;
  if (status === 429) return { kind: "throttled", retryAfterMs, httpStatus: status, detail };
  if (status === 401) return { kind: "credentials", httpStatus: status, detail };
  if (status >= 500) return { kind: "ambiguous", httpStatus: status, detail };
  return { kind: "rejected", httpStatus: status, detail };
}

export function retryAfterMs(res: Response, now = Date.now()): number | null {
  const v = res.headers.get("retry-after") ?? res.headers.get("x-rate-limit-reset");
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 1e9 ? Math.max(0, n * 1000 - now) : n * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

const problem = async (res: Response) => {
  const b = (await res.json().catch(() => null)) as { detail?: string; title?: string; message?: string; errors?: { message?: string }[] } | null;
  return String(b?.detail ?? b?.errors?.[0]?.message ?? b?.message ?? b?.title ?? `HTTP ${res.status}`).slice(0, 300);
};

/** A thrown fetch (timeout, reset) leaves the outcome unknown. */
const thrown = (error: unknown): SendOutcome => ({ kind: "ambiguous", detail: (error as Error)?.name === "AbortError" || (error as Error)?.name === "TimeoutError" ? "Timed out waiting for the provider." : "The connection failed before an answer arrived." });

/** X API v2: POST /2/tweets with a user-context token (tweet.write). The link card shows the article's image. */
export function xAdapter(env: Env = process.env, fetchImpl: Fetch = fetch): ChannelAdapter {
  return {
    channel: "x",
    async send(input, signal) {
      const token = credential("X_USER_ACCESS_TOKEN", env);
      if (!token) return { kind: "credentials", detail: "X_USER_ACCESS_TOKEN is not set." };
      try {
        const res = await fetchImpl("https://api.x.com/2/tweets", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ text: input.body }), signal });
        const bad = classifyHttp(res.status, res.ok ? "" : await problem(res), res.status === 429 ? retryAfterMs(res) : null);
        if (bad) return bad;
        const id = String(((await res.json().catch(() => ({}))) as { data?: { id?: string } }).data?.id ?? "") || null;
        const handle = input.account.replace(/^@/, "");
        return { kind: "sent", providerRef: id, providerUrl: id ? `https://x.com/${encodeURIComponent(handle)}/status/${id}` : null, httpStatus: res.status };
      } catch (error) {
        return thrown(error);
      }
    },
  };
}

/** LinkedIn Posts API (POST /rest/posts) as the configured author, with the article as the post's link card. */
export function linkedinAdapter(env: Env = process.env, fetchImpl: Fetch = fetch): ChannelAdapter {
  return {
    channel: "linkedin",
    async send(input, signal) {
      const token = credential("LINKEDIN_ACCESS_TOKEN", env);
      const version = env.LINKEDIN_API_VERSION?.trim();
      if (!token) return { kind: "credentials", detail: "LINKEDIN_ACCESS_TOKEN is not set." };
      if (!version) return { kind: "rejected", detail: "LINKEDIN_API_VERSION is not set (requires manual configuration)." };
      const payload = {
        author: input.account,
        commentary: input.body,
        visibility: input.audience === "connections" ? "CONNECTIONS" : "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        content: { article: { source: input.link, title: (input.title ?? input.body.split("\n")[0] ?? "").slice(0, 200) } },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      };
      try {
        const res = await fetchImpl("https://api.linkedin.com/rest/posts", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "LinkedIn-Version": version, "X-Restli-Protocol-Version": "2.0.0" },
          body: JSON.stringify(payload),
          signal,
        });
        const bad = classifyHttp(res.status, res.ok ? "" : await problem(res), res.status === 429 ? retryAfterMs(res) : null);
        if (bad) return bad;
        const ref = res.headers.get("x-restli-id") || null;
        return { kind: "sent", providerRef: ref, providerUrl: ref ? `https://www.linkedin.com/feed/update/${encodeURIComponent(ref)}/` : null, httpStatus: res.status };
      } catch (error) {
        return thrown(error);
      }
    },
  };
}

const marker = (key: string) => `<!-- moks-distribution:${key} -->`;

/** GitHub: a comment on the configured repository's issue or discussion thread, carrying the key as an HTML comment so a lookup can find it. */
export function githubAdapter(env: Env = process.env, fetchImpl: Fetch = fetch): ChannelAdapter {
  const repo = env.GITHUB_CROSSLINK_REPO?.trim() ?? "";
  const headers = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" });
  const issueOf = (audience: string) => audience.replace(/^issue:/, "");
  return {
    channel: "github",
    async send(input, signal) {
      const token = credential("GITHUB_CROSSLINK_TOKEN", env);
      if (!token) return { kind: "credentials", detail: "GITHUB_CROSSLINK_TOKEN is not set." };
      try {
        const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues/${issueOf(input.audience)}/comments`, { method: "POST", headers: headers(token), body: JSON.stringify({ body: `${input.body}\n\n${marker(input.idempotencyKey)}` }), signal });
        const bad = classifyHttp(res.status, res.ok ? "" : await problem(res), res.status === 429 || res.status === 403 ? retryAfterMs(res) : null);
        if (bad) return bad;
        const b = (await res.json().catch(() => ({}))) as { id?: number; html_url?: string };
        return { kind: "sent", providerRef: b.id ? String(b.id) : null, providerUrl: b.html_url ?? null, httpStatus: res.status };
      } catch (error) {
        return thrown(error);
      }
    },
    async lookup(input) {
      const token = credential("GITHUB_CROSSLINK_TOKEN", env);
      if (!token) return { kind: "unknown", detail: "GITHUB_CROSSLINK_TOKEN is not set." };
      try {
        const res = await fetchImpl(`https://api.github.com/repos/${repo}/issues/${issueOf(input.audience)}/comments?per_page=100`, { headers: headers(token), signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return { kind: "unknown", detail: `GitHub answered HTTP ${res.status}.` };
        const list = (await res.json().catch(() => [])) as { id?: number; html_url?: string; body?: string }[];
        const hit = list.find((c) => String(c.body ?? "").includes(marker(input.idempotencyKey)));
        return hit ? { kind: "found", providerRef: hit.id ? String(hit.id) : null, providerUrl: hit.html_url ?? null } : { kind: "not_found" };
      } catch (error) {
        return { kind: "unknown", detail: (error as Error).message.slice(0, 200) };
      }
    },
  };
}

/**
 * Mailchimp (the site's own audience, D-187): a static segment of exactly the addresses that passed consent and
 * suppression, a campaign to that segment titled with the delivery's key, its content, then send. A lookup finds the
 * campaign by that key.
 */
export function newsletterAdapter(env: Env = process.env, fetchImpl: Fetch = fetch): ChannelAdapter {
  const cfg = () => mailchimpConfig(env);
  const fail = (error: unknown): SendOutcome => {
    if (error instanceof MailchimpError) return classifyHttp(error.status, error.message) ?? { kind: "ambiguous", detail: error.message };
    return thrown(error);
  };
  return {
    channel: "newsletter",
    async recipients() {
      const c = cfg();
      if (!c) return [];
      const out: Recipient[] = [];
      for (let offset = 0; offset < 100_000; offset += 1000) {
        const page = await listMembers(c, { offset, count: 1000, fetchImpl });
        out.push(...page.members.map((m) => ({ address: m.email, hash: memberHash(m.email), status: m.status })));
        if (page.members.length < 1000 || out.length >= page.total) break;
      }
      return out;
    },
    async send(input) {
      const c = cfg();
      if (!c) return { kind: "credentials", detail: "Mailchimp is not configured." };
      if (!input.recipients?.length) return { kind: "rejected", detail: "No recipient passed consent and suppression." };
      const replyTo = env.NEWSLETTER_REPLY_TO?.trim();
      if (!replyTo) return { kind: "rejected", detail: "NEWSLETTER_REPLY_TO is not set (Settings → Email & notifications → Newsletter)." };
      try {
        const segment = await createStaticSegment(c, `distribution ${input.idempotencyKey.slice(0, 12)}`, input.recipients, fetchImpl);
        const campaign = await createCampaign(c, { title: `${input.title ?? "Article"} [dist:${input.idempotencyKey}]`, subject: input.title ?? input.siteName, previewText: input.body.slice(0, 150), fromName: env.NEWSLETTER_FROM_NAME?.trim() || input.siteName, replyTo }, fetchImpl, segment);
        await setCampaignContent(c, campaign.id, campaignHtml({ siteName: input.siteName, title: input.title ?? "", description: input.body.replace(input.link, "").trim(), url: input.link, imageUrl: input.media?.url ?? null }), fetchImpl);
        await sendCampaign(c, campaign.id, fetchImpl);
        return { kind: "sent", providerRef: campaign.id, providerUrl: null, detail: { recipients: input.recipients.length } };
      } catch (error) {
        return fail(error);
      }
    },
    async lookup(input) {
      const c = cfg();
      if (!c) return { kind: "unknown", detail: "Mailchimp is not configured." };
      try {
        const found = (await findCampaigns(c, `[dist:${input.idempotencyKey}]`, fetchImpl)).find((x) => x.status === "sent" || x.status === "sending");
        return found ? { kind: "found", providerRef: found.id, providerUrl: null } : { kind: "not_found" };
      } catch (error) {
        return { kind: "unknown", detail: (error as Error).message.slice(0, 200) };
      }
    },
  };
}

/**
 * RSS: the site's own feed lists a published article by itself (lib/seo/feed.ts). Nothing is sent; the receipt records
 * that the article is a feed item. Feed links carry no campaign parameters (they are the canonical URL), so RSS visits
 * cannot be told apart from other direct visits.
 */
export function rssAdapter(feedUrl: string): ChannelAdapter {
  return {
    channel: "rss",
    async send() {
      return { kind: "sent", providerRef: null, providerUrl: feedUrl, detail: { note: "Listed in the site's own feed; feed readers fetch it themselves." } };
    },
    async lookup() {
      return { kind: "not_found" };
    },
  };
}

/** The real adapters for every channel (each still needs its configuration; config.ts decides availability). */
export function liveAdapters(env: Env = process.env, fetchImpl: Fetch = fetch): Record<DistChannel, ChannelAdapter> {
  const site = (env.SITE_URL?.trim() || "https://jithendar.com").replace(/\/+$/, "");
  return { x: xAdapter(env, fetchImpl), linkedin: linkedinAdapter(env, fetchImpl), github: githubAdapter(env, fetchImpl), newsletter: newsletterAdapter(env, fetchImpl), rss: rssAdapter(`${site}/feed.xml`) };
}
