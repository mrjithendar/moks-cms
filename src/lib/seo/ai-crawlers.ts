import { siteFile as siteJson } from "@/config/site";

/**
 * AI crawlers, by what an Allow gives them:
 * - `search`: fetch pages to answer a reader's question and cite them (ChatGPT search, Claude, Perplexity). Blocking
 *   these removes the site from AI answers.
 * - `training`: collect pages for model training. Blocking these does not affect search or AI answers.
 *
 * The policy's default is per site (`aiCrawlers` in the site's site.json, both default "allow"); an admin can override
 * it in Settings → Editorial calendar → Robots.txt & AI crawlers, per purpose and per crawler (D-124; the admin's choice is
 * read by lib/seo/robots-settings.ts effectiveAiCrawlerPolicy(), the one place that merges the two). It is written
 * into robots.txt as one explicit group per crawler, so the technical audit can verify it and readers of robots.txt
 * see the intent.
 * Tokens are the robots.txt product tokens each vendor documents (Google-Extended and Applebot-Extended are tokens
 * only: no crawler sends them as a User-Agent).
 */
export type AiCrawlerPurpose = "search" | "training";
export type AiCrawler = { token: string; vendor: string; purpose: AiCrawlerPurpose; /** A User-Agent the crawler sends, for the access check; null for robots-only tokens. */ userAgent: string | null };

export const AI_CRAWLERS: readonly AiCrawler[] = [
  { token: "OAI-SearchBot", vendor: "OpenAI", purpose: "search", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot" },
  { token: "ChatGPT-User", vendor: "OpenAI", purpose: "search", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot" },
  { token: "Claude-SearchBot", vendor: "Anthropic", purpose: "search", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)" },
  { token: "Claude-User", vendor: "Anthropic", purpose: "search", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)" },
  { token: "PerplexityBot", vendor: "Perplexity", purpose: "search", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)" },
  { token: "Perplexity-User", vendor: "Perplexity", purpose: "search", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)" },
  { token: "GPTBot", vendor: "OpenAI", purpose: "training", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.1; +https://openai.com/gptbot" },
  { token: "ClaudeBot", vendor: "Anthropic", purpose: "training", userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)" },
  { token: "Google-Extended", vendor: "Google", purpose: "training", userAgent: null },
  { token: "Applebot-Extended", vendor: "Apple", purpose: "training", userAgent: null },
  { token: "CCBot", vendor: "Common Crawl", purpose: "training", userAgent: "CCBot/2.0 (https://commoncrawl.org/faq/)" },
  { token: "meta-externalagent", vendor: "Meta", purpose: "training", userAgent: "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)" },
];

export type AiCrawlerDecision = "allow" | "block";

/** Allow or block per purpose, and optionally per crawler (`overrides`, by robots.txt token), which wins over its purpose. */
export type AiCrawlerPolicy = Record<AiCrawlerPurpose, AiCrawlerDecision> & { overrides?: Readonly<Partial<Record<string, AiCrawlerDecision>>> };

/** The site's default: site.json `aiCrawlers`. Anything but "block" is "allow". */
export function aiCrawlerPolicy(file: unknown = siteJson): AiCrawlerPolicy {
  const raw = (file as { aiCrawlers?: Partial<Record<string, unknown>> }).aiCrawlers ?? {};
  const pick = (v: unknown) => (v === "block" ? "block" : "allow");
  return { search: pick(raw.search), training: pick(raw.training) };
}

export const aiCrawlerAllowed = (c: AiCrawler, policy: AiCrawlerPolicy) => (policy.overrides?.[c.token] ?? policy[c.purpose]) === "allow";

/** The crawler a robots.txt User-agent names (product tokens match case-insensitively), if it is one of AI_CRAWLERS. */
export const aiCrawlerByToken = (name: string): AiCrawler | undefined => AI_CRAWLERS.find((c) => c.token.toLowerCase() === name.trim().toLowerCase());

/**
 * What an admin saved (Settings → Editorial calendar → Robots.txt & AI crawlers): per purpose "allow", "block" or empty
 * (the site.json default), and per-crawler exceptions by token.
 */
export type AiCrawlerSetting = { search?: AiCrawlerDecision | ""; training?: AiCrawlerDecision | ""; overrides?: Partial<Record<string, AiCrawlerDecision>> };

const decision = (v: unknown): AiCrawlerDecision | null => (v === "allow" || v === "block" ? v : null);

/**
 * The effective policy: `defaults` (site.json) with the admin's setting laid over it, purpose by purpose, then the
 * admin's per-crawler exceptions. Pure, so the settings form's preview and the server compute the same policy.
 * Unknown tokens and values are ignored.
 */
export function mergeAiCrawlerPolicy(defaults: AiCrawlerPolicy, admin?: AiCrawlerSetting | null): AiCrawlerPolicy {
  const overrides: Partial<Record<string, AiCrawlerDecision>> = { ...defaults.overrides };
  for (const [token, v] of Object.entries(admin?.overrides ?? {})) {
    const c = aiCrawlerByToken(token);
    const d = decision(v);
    if (c && d) overrides[c.token] = d;
  }
  const policy: AiCrawlerPolicy = { search: decision(admin?.search) ?? defaults.search, training: decision(admin?.training) ?? defaults.training };
  return Object.keys(overrides).length ? { ...policy, overrides } : policy;
}

/** The crawlers whose decision differs from their purpose's (the exceptions robots.txt's comment names). */
export const aiCrawlerExceptions = (policy: AiCrawlerPolicy): AiCrawler[] => AI_CRAWLERS.filter((c) => policy.overrides?.[c.token] && policy.overrides[c.token] !== policy[c.purpose]);
