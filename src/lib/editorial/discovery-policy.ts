import { z } from "zod";

/**
 * Topic discovery settings (D-150), with no server dependencies so the settings form can use them. Stored in the
 * `setting` table (key "editorial_discovery") by discovery.ts; Editorial → Editorial Settings → Discovery → Topic Discovery.
 *
 * Discovery is off until an admin switches it on. Filter and sample-size numbers start empty (empty means "not applied"
 * for a filter and "the API's minimum" for the sample size); rate-limit intervals start with sensible non-null defaults
 * for non-paid sources while DataForSEO stays empty until explicitly enabled. X requests also count towards X topic
 * spikes' monthly request cap.
 */
const optionalInt = (min: number, max: number) => z.union([z.number().int().min(min).max(max), z.null()]);
const line = z.string().trim().min(1).max(512);

export const discoverySettingsSchema = z.object({
  /** The admin's switch: the discovery flow does nothing while it is off. */
  enabled: z.boolean(),
  x: z.object({
    /** Read trends for these places (Yahoo WOEIDs: 1 worldwide, 23424848 India…). Empty: no trends are read. */
    woeids: z.array(z.number().int().min(1).max(99_999_999)).max(10),
    /** Search recent posts for these queries ("Label | query"), plus X topic spikes' topics when `useSpikeTopics`. */
    queries: z.array(line).max(50),
    useSpikeTopics: z.boolean(),
    /** Posts read per search. Empty: X's minimum (10). */
    postsPerQuery: optionalInt(10, 100),
    /** Spam and quality filters that need a number; each applies only when set. */
    minFollowers: optionalInt(0, 10_000_000),
    minAccountAgeDays: optionalInt(0, 10_000),
    minEngagement: optionalInt(0, 1_000_000),
  }),
  news: z.object({
    /** Fetch the content sources and use their story clusters (news_ingest_flow's work, done in the same run). */
    enabled: z.boolean(),
    /** Stories seen in the last this many hours. Empty: since the previous discovery run. */
    windowHours: optionalInt(1, 720),
  }),
  seo: z.object({
    /** Search Console gaps: queries with demand that no article answers (Settings → Content & links thresholds). */
    contentGaps: z.boolean(),
    /** Content ideas from Promotion (Search Console page-two queries, Reddit threads). */
    contentIdeas: z.boolean(),
  }),
  /**
   * DataForSEO keyword ideas (D-178): Labs keyword ideas (Live) for these seed keywords, within DataForSEO's monthly
   * budget (Settings → Integrations → DataForSEO). Off while the seed list is empty, and while its interval below is empty (a
   * paid source is never asked on every run of an hourly flow by default).
   */
  dataforseo: z.object({
    seeds: z.array(z.string().trim().min(2).max(80)).max(50),
    /** Ideas asked per run. Empty: DataForSEO's own default. */
    maxIdeas: optionalInt(1, 1000),
  }),
  /**
   * Per-source rate limits (D-178): find_content_topics_flow runs on its schedule and asks a source only when at least
   * this many minutes have passed since it was last asked. Empty (null): skipped on scheduled runs (still runnable via
   * manual Run now for non-paid sources; DataForSEO requires both seeds and an interval). Defaults: news 60, ideas 60,
   * x 360, gsc 1440, dataforseo null. A source that fails is asked again after a back-off that doubles with each
   * failure in a row (1 minute, then 2, 4 … up to 6 hours), or its interval when longer.
   */
  intervals: z.object({ x: optionalInt(1, 10_080), dataforseo: optionalInt(1, 10_080), news: optionalInt(1, 10_080), gsc: optionalInt(1, 10_080), ideas: optionalInt(1, 10_080) }),
});
export type DiscoverySettings = z.infer<typeof discoverySettingsSchema>;

export const DEFAULT_DISCOVERY_SETTINGS: DiscoverySettings = {
  enabled: false,
  x: { woeids: [], queries: [], useSpikeTopics: true, postsPerQuery: null, minFollowers: null, minAccountAgeDays: null, minEngagement: null },
  news: { enabled: true, windowHours: null },
  seo: { contentGaps: true, contentIdeas: true },
  dataforseo: { seeds: [], maxIdeas: null },
  intervals: { x: 360, dataforseo: null, news: 60, gsc: 1440, ideas: 60 },
};

/** The sources find_content_topics_flow asks, each with its own rate limit and failure state (seo_discovery_sources). */
export const DISCOVERY_SOURCES = ["x", "dataforseo", "news", "gsc", "ideas"] as const;
export type DiscoverySource = (typeof DISCOVERY_SOURCES)[number];
export const DISCOVERY_SOURCE_LABELS: Record<DiscoverySource, string> = { x: "X", dataforseo: "DataForSEO", news: "Content sources (RSS and news)", gsc: "Search Console gaps", ideas: "Content ideas" };

/** X API v2 endpoints discovery may use; which ones this account may call is the capability probe's answer. */
export const X_ENDPOINTS = ["counts_recent", "search_recent", "trends_by_woeid", "personalized_trends"] as const;
export type XEndpoint = (typeof X_ENDPOINTS)[number];

export const X_ENDPOINT_LABELS: Record<XEndpoint, string> = {
  counts_recent: "Post counts (GET /2/tweets/counts/recent)",
  search_recent: "Recent search (GET /2/tweets/search/recent)",
  trends_by_woeid: "Trends by place (GET /2/trends/by/woeid/:id)",
  personalized_trends: "Personalized trends (GET /2/users/personalized_trends)",
};

/**
 * What the probe found for one endpoint:
 * - available: answered 200;
 * - rate_limited: exists for this account but the window is used up (`reset`);
 * - not_permitted: X refused it for this app's access level or authentication (403);
 * - needs_user_context: only with a user's sign-in (OAuth 2 user token), not an app bearer token;
 * - no_credits: the developer account has no credits (402);
 * - unauthorized: the token itself was refused (401);
 * - error: anything else (network, 5xx).
 */
export const X_CAPABILITY_STATES = ["available", "rate_limited", "not_permitted", "needs_user_context", "no_credits", "unauthorized", "error"] as const;
export type XCapabilityState = (typeof X_CAPABILITY_STATES)[number];
export type XCapability = { state: XCapabilityState; httpStatus: number | null; detail: string; rateLimit: { limit: number | null; remaining: number | null; reset: string | null } | null };
export type XCapabilities = { checkedAt: string; endpoints: Partial<Record<XEndpoint, XCapability>> };

/** Usable now: answered, or only rate-limited (it exists for this account; wait for the window). */
export const usable = (c: XCapability | undefined) => c?.state === "available" || c?.state === "rate_limited";
