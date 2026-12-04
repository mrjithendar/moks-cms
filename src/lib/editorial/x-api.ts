import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { recordXRequest } from "../metrics";
import { XApiError } from "../seo-intel/x-topics";
import { X_ENDPOINTS, type XCapabilities, type XCapability, type XCapabilityState, type XEndpoint } from "./discovery-policy";

/**
 * X API v2 for topic discovery (D-150). The web app holds the bearer token (runtime setting X_BEARER_TOKEN) and makes
 * every request; the agent asks through callbacks and never sees it. Nothing here stores or logs the token or post
 * text: trends are names and counts, searches are counts, engagement sums, hashtags and post ids.
 *
 * Not every endpoint is open to every account (access level, pay-per-use credits, user context). `probeXCapabilities`
 * asks each one once and records what X answered; discovery only calls endpoints the last probe found usable.
 */
const API = "https://api.x.com/2";
export const X_CAPABILITIES_KEY = "x_api_capabilities";
/** Every job type whose rows count X requests against the monthly cap (x-topics.ts monthRequests). */
export const X_DISCOVERY_JOB = "x_discovery";
export const X_PROBE_JOB = "x_capabilities";

type Fetch = typeof fetch;

/** A probe request per endpoint: cheap, read-only, against X's own developer account. */
const PROBES: Record<XEndpoint, string> = {
  counts_recent: `${API}/tweets/counts/recent?${new URLSearchParams({ query: "from:XDevelopers", granularity: "day" })}`,
  search_recent: `${API}/tweets/search/recent?${new URLSearchParams({ query: "from:XDevelopers", max_results: "10" })}`,
  trends_by_woeid: `${API}/trends/by/woeid/1?${new URLSearchParams({ max_trends: "1" })}`,
  personalized_trends: `${API}/users/personalized_trends`,
};

function rateLimitOf(res: Response): XCapability["rateLimit"] {
  const n = (h: string) => {
    const v = res.headers.get(h);
    return v === null || v === "" || Number.isNaN(Number(v)) ? null : Number(v);
  };
  const reset = n("x-rate-limit-reset");
  const limit = n("x-rate-limit-limit");
  const remaining = n("x-rate-limit-remaining");
  if (limit === null && remaining === null && reset === null) return null;
  return { limit, remaining, reset: reset === null ? null : new Date(reset * 1000).toISOString() };
}

/** X's own words for a refused request (never the token). */
function xReason(body: unknown, status: number): string {
  const b = (body ?? {}) as { errors?: { message?: string }[]; detail?: string; title?: string; reason?: string };
  return String(b.detail ?? b.errors?.[0]?.message ?? b.title ?? `HTTP ${status}`).slice(0, 300);
}

/** A probe's answer as the request counter's outcome (the same codes XApiError uses for discovery requests). */
const PROBE_OUTCOME: Record<XCapabilityState, string> = { available: "ok", rate_limited: "rate_limited", no_credits: "quota", unauthorized: "auth", not_permitted: "auth", needs_user_context: "auth", error: "api" };

/** What one probe answer means (pure). */
export function classifyProbe(status: number, body: unknown): { state: XCapabilityState; detail: string } {
  const b = (body ?? {}) as { title?: string; reason?: string; type?: string };
  const reason = xReason(body, status);
  if (status >= 200 && status < 300) return { state: "available", detail: "Answered." };
  if (status === 401) return { state: "unauthorized", detail: `The bearer token was refused: ${reason}` };
  if (status === 402) return { state: "no_credits", detail: `No credits left on the developer account: ${reason}` };
  if (status === 429) return { state: "rate_limited", detail: `Available, but the rate limit is used up: ${reason}` };
  if (status === 403) {
    const text = `${b.title ?? ""} ${b.reason ?? ""} ${b.type ?? ""} ${reason}`.toLowerCase();
    if (/unsupported authentication|user context|oauth ?2(\.0)? user|application-only/.test(text)) return { state: "needs_user_context", detail: `Needs a user's sign-in, not an app token: ${reason}` };
    return { state: "not_permitted", detail: `Not included in this app's access: ${reason}` };
  }
  if (status === 404) return { state: "not_permitted", detail: `Not available to this account: ${reason}` };
  return { state: "error", detail: `HTTP ${status}: ${reason}` };
}

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null);
}

/** Ask every discovery endpoint once (one request each, counted against the monthly cap) and keep the answers. */
export async function probeXCapabilities(token: string, opts: { fetchImpl?: Fetch; now?: Date; actorId?: string | null } = {}): Promise<XCapabilities> {
  const f = opts.fetchImpl ?? fetch;
  const endpoints: XCapabilities["endpoints"] = {};
  let sent = 0;
  for (const id of X_ENDPOINTS) {
    try {
      const res = await f(PROBES[id], { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
      sent++;
      const c = classifyProbe(res.status, await readJson(res));
      endpoints[id] = { ...c, httpStatus: res.status, rateLimit: rateLimitOf(res) };
      recordXRequest(id, PROBE_OUTCOME[c.state]);
    } catch (e) {
      endpoints[id] = { state: "error", httpStatus: null, detail: `X request failed: ${(e as Error).message}`.slice(0, 300), rateLimit: null };
      recordXRequest(id, "network");
    }
  }
  const caps: XCapabilities = { checkedAt: (opts.now ?? new Date()).toISOString(), endpoints };
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: X_CAPABILITIES_KEY, value: caps, updatedBy: opts.actorId ?? null })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: caps, updatedBy: opts.actorId ?? null, updatedAt: new Date() } });
  await recordRequests(db, X_PROBE_JOB, `probe:${caps.checkedAt}`, sent, "succeeded");
  log.info("x capabilities probed", { operation: "x_capabilities", outcome: Object.values(endpoints).map((e) => e?.state).join(",") });
  return caps;
}

export async function getXCapabilities(): Promise<XCapabilities | null> {
  const db = await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, X_CAPABILITIES_KEY));
  return (row?.value as XCapabilities | undefined) ?? null;
}

/** Count X requests on one seo_sync_jobs row per run (so a run that dies mid-way still counts what it sent). */
export async function recordRequests(db: Db, jobType: string, correlationId: string, n: number, status: string, detail: Record<string, unknown> = {}) {
  if (n <= 0 && status === "running") return;
  const [row] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_sync_jobs where job_type = ${jobType} and correlation_id = ${correlationId} limit 1`));
  if (row) {
    await db.execute(sql`update seo_sync_jobs set api_requests = api_requests + ${n}, status = ${status}, finished_at = case when ${status} = 'running' then finished_at else now() end, detail = detail || ${JSON.stringify(detail)}::jsonb where id = ${row.id}`);
    return;
  }
  await db.execute(sql`
    insert into seo_sync_jobs (job_type, trigger, status, started_at, finished_at, rows_written, api_requests, correlation_id, actor, detail)
    values (${jobType}, 'manual', ${status}, now(), ${status === "running" ? null : new Date().toISOString()}::timestamptz, 0, ${n}, ${correlationId}, 'editorial-discovery', ${JSON.stringify(detail)}::jsonb)`);
}

// --- Posts, spam and quality ------------------------------------------------------------------------------------

export type XPost = { id: string; text: string; createdAt: string | null; authorId: string | null; likes: number; reposts: number; replies: number; quotes: number; impressions: number; hashtags: string[]; sensitive: boolean };
export type XAuthor = { id: string; createdAt: string | null; followers: number | null };
export type PostRules = { minFollowers: number | null; minAccountAgeDays: number | null; minEngagement: number | null };
export type DropReason = "sensitive" | "promotional" | "low_content" | "hashtag_spam" | "duplicate" | "followers" | "account_age" | "engagement";

/** Promotional and engagement-bait wording (always applied: these are never news). */
const PROMO = /\b(giveaway|promo ?code|discount code|use code|coupon|airdrop|presale|pre-sale|buy now|limited (time )?offer|\d+% off|dm (me|us) for|follow back|follow for follow|f4f|join (our|my) (telegram|discord|whatsapp)|crypto signals?|pump|100x|free (money|crypto|followers))\b/i;
const URL_RE = /https?:\/\/\S+/g;

const normalize = (text: string) => text.replace(URL_RE, " ").replace(/[@#][\w_]+/g, " ").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
export const engagementOf = (p: Pick<XPost, "likes" | "reposts" | "replies" | "quotes">) => p.likes + p.reposts + p.replies + p.quotes;

/**
 * Drop spam and low-quality posts (pure). Always: possibly sensitive, promotional wording, too little text besides
 * links/tags/mentions (fewer than three words), more than five hashtags, copies of a post already kept (copy-paste
 * accounts). The owner's numeric rules apply only when set.
 */
export function filterPosts(posts: XPost[], authors: Map<string, XAuthor>, rules: PostRules, now = new Date()): { kept: XPost[]; dropped: Partial<Record<DropReason, number>> } {
  const dropped: Partial<Record<DropReason, number>> = {};
  const seen = new Set<string>();
  const kept: XPost[] = [];
  const drop = (r: DropReason) => (dropped[r] = (dropped[r] ?? 0) + 1);
  for (const p of posts) {
    const words = normalize(p.text);
    const author = p.authorId ? authors.get(p.authorId) : undefined;
    if (p.sensitive) drop("sensitive");
    else if (PROMO.test(p.text)) drop("promotional");
    else if (words.split(" ").filter(Boolean).length < 3) drop("low_content");
    else if (p.hashtags.length > 5) drop("hashtag_spam");
    else if (seen.has(words)) drop("duplicate");
    else if (rules.minFollowers !== null && (author?.followers ?? 0) < rules.minFollowers) drop("followers");
    else if (rules.minAccountAgeDays !== null && (!author?.createdAt || (now.getTime() - Date.parse(author.createdAt)) / 86_400_000 < rules.minAccountAgeDays)) drop("account_age");
    else if (rules.minEngagement !== null && engagementOf(p) < rules.minEngagement) drop("engagement");
    else {
      seen.add(words);
      kept.push(p);
    }
  }
  return { kept, dropped };
}

/** Engagement sums, top hashtags and the most engaged post ids of the kept posts (pure). */
export function summarizePosts(kept: XPost[]) {
  const sum = (k: "likes" | "reposts" | "replies" | "quotes" | "impressions") => kept.reduce((n, p) => n + p[k], 0);
  const tags = new Map<string, number>();
  for (const p of kept) for (const t of new Set(p.hashtags.map((h) => h.toLowerCase()))) tags.set(t, (tags.get(t) ?? 0) + 1);
  return {
    posts: kept.length,
    likes: sum("likes"),
    reposts: sum("reposts"),
    replies: sum("replies"),
    quotes: sum("quotes"),
    impressions: sum("impressions"),
    hashtags: [...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([tag, n]) => ({ tag, posts: n })),
    top: [...kept].sort((a, b) => engagementOf(b) - engagementOf(a)).slice(0, 5).map((p) => ({ id: p.id, url: `https://x.com/i/web/status/${p.id}`, engagement: engagementOf(p), at: p.createdAt })),
  };
}

function throwFor(status: number, body: unknown): never {
  const reason = xReason(body, status);
  if (status === 401 || status === 403) throw new XApiError(`X refused the request (HTTP ${status}): ${reason}`, "auth");
  if (status === 402) throw new XApiError(`X: no credits left on the developer account: ${reason}`, "quota");
  if (status === 429) throw new XApiError(`X: rate limit reached (HTTP 429): ${reason}`, "rate_limited");
  if (status === 400) throw new XApiError(`X did not accept the query: ${reason}`, "bad_query");
  throw new XApiError(`X HTTP ${status}: ${reason}`, "api");
}

/** Which discovery endpoint a request URL is (for the request counter). */
export function endpointOf(url: string): XEndpoint | "other" {
  const path = new URL(url).pathname;
  if (path.endsWith("/tweets/counts/recent")) return "counts_recent";
  if (path.endsWith("/tweets/search/recent")) return "search_recent";
  if (path.includes("/trends/by/woeid/")) return "trends_by_woeid";
  if (path.endsWith("/users/personalized_trends")) return "personalized_trends";
  return "other";
}

async function xGet(token: string, url: string, f: Fetch, sent: () => void): Promise<unknown> {
  const endpoint = endpointOf(url);
  let res: Response;
  try {
    res = await f(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    recordXRequest(endpoint, "network");
    throw new XApiError(`X request failed: ${(e as Error).message}`.slice(0, 300), "network");
  }
  sent();
  const body = await readJson(res);
  try {
    if (!res.ok) throwFor(res.status, body);
  } catch (e) {
    recordXRequest(endpoint, e instanceof XApiError ? e.code : "api");
    throw e;
  }
  recordXRequest(endpoint, "ok");
  return body;
}

/** Recent posts for a query (one request; `max` between X's 10 and 100), with their authors. */
export async function searchRecent(token: string, query: string, max: number, f: Fetch = fetch, sent: () => void = () => {}): Promise<{ posts: XPost[]; authors: Map<string, XAuthor> }> {
  const params = new URLSearchParams({
    query,
    max_results: String(Math.min(100, Math.max(10, max))),
    "tweet.fields": "created_at,public_metrics,entities,possibly_sensitive,author_id,lang",
    expansions: "author_id",
    "user.fields": "created_at,public_metrics",
  });
  const body = (await xGet(token, `${API}/tweets/search/recent?${params}`, f, sent)) as {
    data?: { id: string; text?: string; created_at?: string; author_id?: string; possibly_sensitive?: boolean; public_metrics?: Record<string, number>; entities?: { hashtags?: { tag: string }[] } }[];
    includes?: { users?: { id: string; created_at?: string; public_metrics?: { followers_count?: number } }[] };
  } | null;
  const posts: XPost[] = (body?.data ?? []).map((d) => ({
    id: String(d.id),
    text: String(d.text ?? ""),
    createdAt: d.created_at ?? null,
    authorId: d.author_id ?? null,
    likes: Number(d.public_metrics?.like_count ?? 0),
    reposts: Number(d.public_metrics?.retweet_count ?? 0),
    replies: Number(d.public_metrics?.reply_count ?? 0),
    quotes: Number(d.public_metrics?.quote_count ?? 0),
    impressions: Number(d.public_metrics?.impression_count ?? 0),
    hashtags: (d.entities?.hashtags ?? []).map((h) => String(h.tag)),
    sensitive: d.possibly_sensitive === true,
  }));
  const authors = new Map<string, XAuthor>((body?.includes?.users ?? []).map((u) => [String(u.id), { id: String(u.id), createdAt: u.created_at ?? null, followers: u.public_metrics?.followers_count ?? null }]));
  return { posts, authors };
}

/** Trends for a place (one request). */
export async function trendsByWoeid(token: string, woeid: number, f: Fetch = fetch, sent: () => void = () => {}): Promise<{ name: string; postCount: number | null; rank: number }[]> {
  const body = (await xGet(token, `${API}/trends/by/woeid/${woeid}?${new URLSearchParams({ max_trends: "50" })}`, f, sent)) as { data?: { trend_name?: string; tweet_count?: number }[] } | null;
  return (body?.data ?? [])
    .filter((t) => t.trend_name)
    .map((t, i) => ({ name: String(t.trend_name), postCount: typeof t.tweet_count === "number" ? t.tweet_count : null, rank: i + 1 }));
}

/** A trend name is worth a topic only when it is not promotional and has words (not only a tag of digits). */
export const usefulTrend = (name: string) => !PROMO.test(name) && /\p{L}{3,}/u.test(name);

/** Stable key of a topic title for merging across runs: lower-case words, no tags or punctuation, sorted. */
export function topicFingerprint(title: string): string {
  const words = normalize(title.replace(/#/g, " ")).split(" ").filter((w) => w.length > 1 && !STOP.has(w));
  return createHash("sha256").update([...new Set(words)].sort().join(" ")).digest("hex").slice(0, 40);
}
const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "are", "was", "new", "how", "what", "why", "vs", "at", "by", "from", "this", "that", "it", "its", "your", "you"]);
