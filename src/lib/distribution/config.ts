import { mailchimpConfig } from "../follow/config";

/**
 * KAN-224 (D-429): which distribution channels are available, read from the environment. Names only leave this module,
 * never a credential's value (the adapters read the values through `credential()`).
 *
 * Every external channel is OFF unless both are true (requires manual configuration):
 * - DISTRIBUTION_LIVE_ADAPTERS=true: the deployment allows the real adapters at all (default off: CI, previews and
 *   test sites never reach a provider, whatever credentials they hold);
 * - the channel's own credentials are set:
 *   - LinkedIn: LINKEDIN_ACCESS_TOKEN (a member or organization token with w_member_social / w_organization_social)
 *     LINKEDIN_AUTHOR_URN (urn:li:person:… or urn:li:organization:…), the account posts go out as, and
 *     LINKEDIN_API_VERSION (the LinkedIn-Version header, YYYYMM, from LinkedIn's API documentation);
 *   - X: X_USER_ACCESS_TOKEN (OAuth 2.0 user context with tweet.write) and X_ACCOUNT_HANDLE. The existing
 *     X_BEARER_TOKEN is app-only (topic discovery, D-150) and cannot post, so it does not make X available;
 *   - newsletter: the existing Mailchimp key and audience (D-187, Settings → Integrations → Mailchimp);
 *   - GitHub cross-links: GITHUB_CROSSLINK_TOKEN (fine-grained, Issues: write on one repository) and
 *     GITHUB_CROSSLINK_REPO (owner/name).
 * RSS needs nothing: it is the site's own feed (/feed.xml), which lists a published article by itself; its "delivery"
 * only records that the article is in the feed, nothing is sent anywhere.
 *
 * DISTRIBUTION_PAUSED=true pauses every send whatever the admin's switch says (rollback switch).
 * Hourly rate limits per channel: DISTRIBUTION_RATE_<CHANNEL> (sends in a rolling hour).
 */
export const DIST_CHANNELS = ["linkedin", "x", "newsletter", "rss", "github"] as const;
export type DistChannel = (typeof DIST_CHANNELS)[number];
export const isDistChannel = (v: unknown): v is DistChannel => typeof v === "string" && (DIST_CHANNELS as readonly string[]).includes(v);

type Env = Record<string, string | undefined>;
const on = (v: string | undefined) => ["1", "true", "on", "yes"].includes((v ?? "").trim().toLowerCase());
const int = (v: string | undefined, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && v?.trim() ? Math.min(max, Math.max(min, Math.floor(n))) : def;
};

const DEFAULT_RATE: Record<DistChannel, number> = { linkedin: 5, x: 10, newsletter: 1, rss: 60, github: 10 };

export type ChannelState = {
  channel: DistChannel;
  /** Credentials (or, for RSS, nothing) are present. */
  configured: boolean;
  /** Approval and dispatch are allowed: configured, and the live adapters are allowed for external channels. */
  available: boolean;
  /** The account deliveries go out as (a name, never a secret), or null when not configured. */
  account: string | null;
  /** Why the channel is disabled, in words for the admin, or null. */
  why: string | null;
  /** The settings to make it available (names only). */
  needs: string[];
};

export type DistributionConfig = {
  liveAdapters: boolean;
  pausedByEnv: boolean;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** A send that takes longer is treated as ambiguous (it may have gone out). */
  timeoutMs: number;
  rates: Record<DistChannel, number>;
  channels: Record<DistChannel, ChannelState>;
};

function state(channel: DistChannel, live: boolean, account: string | null, needs: string[], missing: string[], extraWhy?: string): ChannelState {
  const configured = missing.length === 0;
  const external = channel !== "rss";
  const available = configured && (!external || live);
  const why = available ? null : !configured ? `Requires manual configuration: ${missing.join(", ")}.${extraWhy ? ` ${extraWhy}` : ""}` : "Live adapters are off in this deployment (DISTRIBUTION_LIVE_ADAPTERS).";
  return { channel, configured, available, account: configured ? account : null, why, needs };
}

export function distributionConfig(env: Env = process.env): DistributionConfig {
  const live = on(env.DISTRIBUTION_LIVE_ADAPTERS);
  const has = (k: string) => Boolean(env[k]?.trim());
  const missing = (...keys: string[]) => keys.filter((k) => !has(k));
  const mc = mailchimpConfig(env);
  const urn = env.LINKEDIN_AUTHOR_URN?.trim() ?? "";
  const repo = env.GITHUB_CROSSLINK_REPO?.trim() ?? "";
  const handle = (env.X_ACCOUNT_HANDLE?.trim() ?? "").replace(/^@/, "");
  const site = (env.SITE_URL?.trim() || "https://jithendar.com").replace(/\/+$/, "");
  const badUrn = urn && !/^urn:li:(person|organization):[A-Za-z0-9_-]+$/.test(urn);
  const badRepo = repo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo);
  return {
    liveAdapters: live,
    pausedByEnv: on(env.DISTRIBUTION_PAUSED),
    maxAttempts: int(env.DISTRIBUTION_MAX_ATTEMPTS, 5, 1, 20),
    backoffBaseMs: 60_000,
    backoffMaxMs: 6 * 3_600_000,
    timeoutMs: int(env.DISTRIBUTION_TIMEOUT_MS, 20_000, 1_000, 120_000),
    rates: Object.fromEntries(DIST_CHANNELS.map((c) => [c, int(env[`DISTRIBUTION_RATE_${c.toUpperCase()}`], DEFAULT_RATE[c], 0, 1000)])) as Record<DistChannel, number>,
    channels: {
      linkedin: state("linkedin", live, urn || null, ["LINKEDIN_ACCESS_TOKEN", "LINKEDIN_AUTHOR_URN", "LINKEDIN_API_VERSION"], [...missing("LINKEDIN_ACCESS_TOKEN", "LINKEDIN_AUTHOR_URN", "LINKEDIN_API_VERSION"), ...(badUrn ? ["LINKEDIN_AUTHOR_URN (urn:li:person:… or urn:li:organization:…)"] : [])]),
      x: state(
        "x",
        live,
        handle ? `@${handle}` : null,
        ["X_USER_ACCESS_TOKEN", "X_ACCOUNT_HANDLE"],
        missing("X_USER_ACCESS_TOKEN", "X_ACCOUNT_HANDLE"),
        has("X_BEARER_TOKEN") ? "X_BEARER_TOKEN is an app-only token for topic discovery and cannot post." : undefined,
      ),
      newsletter: state("newsletter", live, mc ? `mailchimp:${mc.audienceId}` : null, ["MAILCHIMP_API_KEY", "MAILCHIMP_AUDIENCE_ID"], mc ? [] : ["Mailchimp key and audience (Settings → Integrations → Mailchimp)"]),
      rss: state("rss", live, `${site}/feed.xml`, [], []),
      github: state("github", live, repo || null, ["GITHUB_CROSSLINK_TOKEN", "GITHUB_CROSSLINK_REPO"], [...missing("GITHUB_CROSSLINK_TOKEN", "GITHUB_CROSSLINK_REPO"), ...(badRepo ? ["GITHUB_CROSSLINK_REPO (owner/name)"] : [])]),
    },
  };
}

/** A channel's credential, for its adapter only. Never logged, shown or stored. */
export function credential(name: "LINKEDIN_ACCESS_TOKEN" | "X_USER_ACCESS_TOKEN" | "GITHUB_CROSSLINK_TOKEN", env: Env = process.env): string | null {
  return env[name]?.trim() || null;
}

/** Exponential backoff for a send that was refused for now (429): base × 2^(attempt − 1), capped, never sooner than Retry-After. */
export function backoffMs(attempt: number, cfg: Pick<DistributionConfig, "backoffBaseMs" | "backoffMaxMs">, retryAfterMs: number | null = null): number {
  const exp = Math.min(cfg.backoffMaxMs, cfg.backoffBaseMs * 2 ** Math.max(0, attempt - 1));
  return Math.max(exp, Math.min(retryAfterMs ?? 0, cfg.backoffMaxMs * 4));
}
