/**
 * Every outside service the site can connect to (owner brief 2026-12-04, D-154): Settings → Integrations is the one
 * place their connections, credentials and health are managed, and the other Settings categories refer to them.
 *
 * This file is the directory's content only: names, groups, where each is configured, where its credential is kept,
 * what access it needs. Whether one works is decided at run time from the checks that already exist
 * (lib/integration-health.ts); nothing here is a status. Services the site cannot use are listed with `unavailable`, so
 * an admin looking for one learns that it is not supported (and what to use instead), never that it is connected.
 *
 * Pure and dependency-free (the Settings pages, the guide and the tests import it).
 */

import type { SettingsCategoryId } from "./settings-areas";

/** The directory's groups: the headings of Settings → Integrations (lib/settings-areas.ts SETTINGS_SUBGROUPS). */
export type IntegrationGroup = "google" | "social" | "ai" | "agents" | "sources" | "infrastructure" | "identity";

export const INTEGRATION_GROUP_INFO: Record<IntegrationGroup, string> = {
  google: "Search data, analytics, ads and reader revenue from Google.",
  social: "Social networks the site reads trends from or promotes articles on.",
  ai: "The LLM gateway and the AI services behind generation, retrieval and embeddings.",
  agents: "The SEO agent that runs the crews and flows, and the tools and SEO data services it uses.",
  sources: "Where topics and stories come from.",
  infrastructure: "Cache, storage, video, email, payments and bookings.",
  identity: "How readers sign in, and the check that keeps bots out.",
};

/** The anchor of a group's heading in Admin settings → Integrations (its navigation lists the groups as links to it, D-169). */
export const integrationGroupAnchor = (group: string) => `integrations-${group}`;

/** Where to change an integration: a Settings section (by id) or another admin page. The first is "Configure". */
export type ConfigureLink = { label: string } & ({ section: string } | { href: string });

export type IntegrationDef = {
  id: string;
  name: string;
  group: IntegrationGroup;
  description: string;
  /** Where it is configured; the first entry is the primary one. Empty for an unavailable integration. */
  configure: ConfigureLink[];
  /** Where its credential lives: saved here (sealed) or in the deployment's Secret (names only, never values). */
  credentials: string;
  /** The permissions or OAuth scopes its credential needs. */
  access?: string;
  /** A webhook on this site that the service calls, and the runtime setting that holds its signing secret. */
  webhook?: { path: string; secretEnv: string };
  /** The service's own documentation. */
  docs?: string;
  /** Not supported by this version of the site: why, and what to use instead. Such an entry has no status and no test. */
  unavailable?: string;
};

export const INTEGRATIONS_CATALOGUE: IntegrationDef[] = [
  // Google & measurement
  {
    id: "gsc",
    name: "Google Search Console",
    group: "google",
    description: "Search performance (queries, pages, impressions, clicks, CTR and position), URL Inspection and sitemap submission.",
    configure: [{ label: "Property and service account", section: "search-console" }],
    credentials: "A service account key in the deployment's Secret (GOOGLE_SEO_SERVICE_ACCOUNT_JSON); never stored in the database.",
    access: "The service account is a user of the property (Restricted is enough; URL Inspection needs Full). Scopes: webmasters.readonly, and webmasters for sitemap submission.",
    docs: "https://developers.google.com/webmaster-tools",
  },
  {
    id: "ga4",
    name: "Google Analytics 4",
    group: "google",
    description: "Traffic, acquisition, engagement and landing pages read with the Data API, and the measurement tag on public pages.",
    configure: [
      { label: "Property and service account", section: "search-console" },
      { label: "Measurement tag", section: "analytics" },
    ],
    credentials: "The same service account as Search Console (deployment Secret). The measurement ID (G-…) is public and saved here.",
    access: "Viewer on the GA4 property. Scope: analytics.readonly.",
    docs: "https://developers.google.com/analytics/devguides/reporting/data/v1",
  },
  {
    id: "adsense",
    name: "Google AdSense",
    group: "google",
    description: "Ads on article pages and listings, with consent where the law requires it, and ads.txt.",
    configure: [{ label: "Analytics, ads & consent", section: "analytics" }],
    credentials: "The publisher ID and ad slots are public identifiers, saved here (or in the site's site.json).",
    docs: "https://support.google.com/adsense",
  },
  {
    id: "rrm",
    name: "Reader Revenue Manager",
    group: "google",
    description: "Google's reader prompts (rewarded ads, surveys, contributions) from Publisher Center.",
    configure: [{ label: "Analytics, ads & consent", section: "analytics" }],
    credentials: "The product ID is a public identifier, saved here (or in the site's site.json).",
  },
  {
    id: "pagespeed",
    name: "PageSpeed Insights",
    group: "google",
    description: "Lab and field (CrUX) performance data for the technical SEO checks.",
    configure: [{ label: "Google properties", section: "search-console" }],
    credentials: "An API key in the deployment (PAGESPEED_API_KEY).",
    docs: "https://developers.google.com/speed/docs/insights/v5/get-started",
  },
  {
    id: "bing-webmaster",
    name: "Bing Webmaster",
    group: "google",
    description: "Sends approved URLs to Bing for indexing, within the daily quota set in AI & SEO → Indexing submissions.",
    configure: [{ label: "API key", section: "bing-webmaster" }],
    credentials: "An API key, saved here (encrypted) or in the deployment (BING_WEBMASTER_API_KEY).",
    docs: "https://learn.microsoft.com/en-us/bingwebmaster/getting-access",
  },
  {
    id: "gtm",
    name: "Google Tag Manager",
    group: "google",
    description: "Container-based tag management.",
    configure: [],
    credentials: "None.",
    unavailable: "Not supported. GA4 loads with its own tag (gtag.js) from the measurement ID.",
  },

  // Social & publishing
  {
    id: "x-api",
    name: "X API",
    group: "social",
    description: "Trends, post counts and recent posts for topic discovery and X topic spikes. Only counts and public posts are read; nothing is posted.",
    configure: [{ label: "Bearer token", section: "x-api" }],
    credentials: "An app-only bearer token, saved here (encrypted) or in the deployment (X_BEARER_TOKEN).",
    access: "App-only bearer token. X bills each request to the developer account; the endpoints this account may call are checked by Test.",
    docs: "https://docs.x.com",
  },
  {
    id: "reddit",
    name: "Reddit",
    group: "social",
    description: "The week's top threads in the subreddits chosen for promotion, read-only: nothing is ever posted, voted on or messaged.",
    configure: [{ label: "Promotion settings", section: "promotion" }],
    credentials: "A script app's client ID and secret in the deployment's Secret (REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET).",
    access: "Application-only OAuth (client credentials); read-only.",
    docs: "https://www.reddit.com/dev/api",
  },
  {
    id: "linkedin",
    name: "LinkedIn (distribution)",
    group: "social",
    description: "Distribution: posts an approved article to a LinkedIn profile or page, also to X, the newsletter and a GitHub repository. Nothing is sent while outside delivery is off, and each post needs an admin's approval exactly as shown.",
    configure: [
      { label: "Accounts and tokens", section: "distribution-channels" },
      { label: "Delivery switches and limits", section: "distribution-settings" },
    ],
    credentials: "Tokens saved here (encrypted) or in the deployment (LINKEDIN_ACCESS_TOKEN, X_USER_ACCESS_TOKEN, GITHUB_CROSSLINK_TOKEN).",
    access: "LinkedIn: w_member_social (or w_organization_social). X: a user-context token with tweet.write. GitHub: discussions or issues on one repository.",
    docs: "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api",
  },

  // AI & model gateway
  {
    id: "litellm",
    name: "LiteLLM",
    group: "ai",
    description: "The LLM gateway every AI feature calls: model providers, keys, routing, aliases and budgets are set in LiteLLM itself.",
    configure: [{ label: "Gateway status", section: "llm" }],
    credentials: "Virtual keys in the deployment's Secret (LITELLM_BASE_URL, LITELLM_API_KEY, and the media and practice keys). Provider keys live only in LiteLLM.",
    access: "Each key lists the model aliases it may call and carries its own budget, both set in LiteLLM.",
    docs: "https://docs.litellm.ai",
  },
  {
    id: "rag",
    name: "MOKS RAG",
    group: "ai",
    description: "The shared Hybrid RAG service (rag-api, Qdrant) that indexes published posts for search by meaning.",
    configure: [
      { label: "Address and token", section: "rag-connection" },
      { label: "Collection and reindex", section: "rag" },
    ],
    credentials: "A bearer token, saved here (encrypted) or in the deployment (RAG_BEARER_TOKEN).",
  },
  {
    id: "embeddings",
    name: "Embeddings (Ollama or an API)",
    group: "ai",
    description: "The embeddings service the SEO agent turns text into vectors with.",
    configure: [{ label: "Embeddings provider", section: "embeddings" }],
    credentials: "In the SEO agent's own settings store; a key is sealed with SEO_AGENT_SETTINGS_KEY.",
  },
  {
    id: "bedrock",
    name: "Amazon Bedrock",
    group: "ai",
    description: "Models hosted on AWS.",
    configure: [],
    credentials: "None.",
    unavailable: "Not connected directly. Add Bedrock (or Ollama, or any other provider) models in LiteLLM; the site uses them through LiteLLM's aliases.",
  },

  // Agents, tools & automation
  {
    id: "seo-agent",
    name: "SEO agent (CrewAI runtime)",
    group: "agents",
    description: "The service that runs the crews and flows: discovery, drafting, image generation, SEO jobs and MCP.",
    configure: [{ label: "Connection", section: "seo-agent" }],
    credentials: "Tokens in the deployment's Secret (SEO_AGENT_TOKEN, SEO_AGENT_CALLBACK_TOKEN); its address can be saved here.",
    docs: "https://docs.crewai.com",
  },
  {
    id: "github",
    name: "GitHub (CrewAI configuration)",
    group: "agents",
    description: "The repository that holds the crews and flows as files, written to and read from the console.",
    configure: [{ label: "Repository and token", section: "crewai-repository" }],
    credentials: "A fine-grained token, saved here (encrypted) or in the deployment (CREWAI_CONFIG_GITHUB_TOKEN).",
    access: "Contents (read and write) and Pull requests (read and write) on that one repository.",
    docs: "https://docs.github.com/en/rest",
  },
  {
    id: "lab-github",
    name: "GitHub (Lab experiment code)",
    group: "agents",
    description: "Publishes approved Lab experiment code as a pull request to the Lab's repository. Each bundle needs a person's approval.",
    configure: [{ label: "Token", section: "lab-github" }],
    credentials: "A fine-grained token, saved here (encrypted) or in the deployment (LAB_PUBLISH_GITHUB_TOKEN); the repository is in AI & SEO → Experiment code publishing.",
    access: "Contents (read and write) and Pull requests (read and write) on that one repository.",
    docs: "https://docs.github.com/en/rest",
  },
  {
    id: "dataforseo",
    name: "DataForSEO",
    group: "agents",
    description: "Search volume, keyword difficulty, live Google rankings and backlinks, paid per request.",
    configure: [{ label: "Market, cap and jobs", section: "dataforseo" }],
    credentials: "A login and password in the deployment's Secret (DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD).",
    docs: "https://docs.dataforseo.com",
  },
  {
    id: "mcp",
    name: "MCP servers",
    group: "agents",
    description: "The site's own MCP servers that AI assistants (Claude, MCP Inspector) connect to.",
    configure: [{ label: "AI & SEO → MCP", section: "mcp" }],
    credentials: "None from outside: the site issues OAuth tokens to the clients that connect, and they can be revoked there.",
    docs: "https://modelcontextprotocol.io",
  },

  // Content & research sources
  {
    id: "content-sources",
    name: "Feeds (RSS, Atom, JSON, GitHub releases, sitemaps)",
    group: "sources",
    description: "The content sources topic discovery and the content flows read stories from.",
    configure: [
      { label: "Content sources", href: "/admin/content/sources" },
      { label: "Content fetching", section: "content-fetching" },
    ],
    credentials: "None: feeds are read without credentials.",
  },
  {
    id: "calendars",
    name: "Calendars (Google Calendar, Microsoft 365, iCal)",
    group: "sources",
    description: "The calendar the editorial dates live in: each dated item is an event there, and moving or deleting the event changes the item.",
    configure: [{ label: "Connected calendars", section: "calendars" }],
    credentials: "Google and Microsoft 365: the refresh token from their sign-in; iCal (CalDAV): a user name and app password. Saved here, encrypted with SETTINGS_ENCRYPTION_KEY, and never shown again. A .ics feed needs none.",
    access: "Google: list calendars and read and write events (calendar.calendarlist.readonly, calendar.events). Microsoft 365: offline_access, User.Read, Calendars.ReadWrite. Their OAuth apps are set in the deployment (docs/CALENDARS.md).",
    docs: "https://developers.google.com/calendar",
  },
  {
    id: "news-api",
    name: "News APIs",
    group: "sources",
    description: "Commercial news search services.",
    configure: [],
    credentials: "None.",
    unavailable: "Not supported. News is read from feeds; add a publisher's RSS or Atom feed as a content source.",
  },
  {
    id: "web-search",
    name: "Web search providers",
    group: "sources",
    description: "Search APIs for research.",
    configure: [],
    credentials: "None.",
    unavailable: "Not supported as a connection. The crews read the documentation sites allowed in the agent's settings.",
  },

  // Infrastructure & commerce
  {
    id: "cloudflare",
    name: "Cloudflare",
    group: "infrastructure",
    description: "Purges Cloudflare's copies of pages when content changes, from the admin bar and Tools → Cache.",
    configure: [
      { label: "Zone and API token", section: "cloudflare" },
      { label: "What is purged", section: "cloudflare-purge" },
    ],
    credentials: "An API token, saved here (encrypted) or in the deployment (CLOUDFLARE_API_TOKEN).",
    access: "Zone → Cache Purge → Purge on this zone only (optional: Zone → Zone → Read, to show the zone and plan).",
    docs: "https://developers.cloudflare.com/fundamentals/api/get-started/create-token/",
  },
  {
    id: "media-storage",
    name: "Cloudflare R2 / Amazon S3",
    group: "infrastructure",
    description: "The bucket for uploads, invoices, backups and the SEO agent's data.",
    configure: [{ label: "Bucket and keys", section: "media-storage" }],
    credentials: "An access key, saved here (encrypted), or R2_*/S3_* in the deployment (the form is then read-only).",
    access: "Object read and write on that bucket.",
    docs: "https://developers.cloudflare.com/r2/",
  },
  {
    id: "cloudflare-stream",
    name: "Cloudflare Stream",
    group: "infrastructure",
    description: "Adaptive streaming for generated videos.",
    configure: [
      { label: "Account and token", section: "cloudflare-stream" },
      { label: "Offer it to authors", section: "video-destinations" },
    ],
    credentials: "An API token, saved here (encrypted) or in the deployment (CF_STREAM_API_TOKEN).",
    access: "Stream: Edit only.",
    docs: "https://developers.cloudflare.com/stream/",
  },
  {
    id: "mux",
    name: "Mux",
    group: "infrastructure",
    description: "Adaptive streaming for generated videos.",
    configure: [
      { label: "Access token", section: "mux" },
      { label: "Offer it to authors", section: "video-destinations" },
    ],
    credentials: "A token ID and secret, saved here (encrypted) or in the deployment (MUX_TOKEN_SECRET).",
    access: "Mux Video read and write.",
    docs: "https://docs.mux.com",
  },
  {
    id: "bunny-stream",
    name: "Bunny Stream",
    group: "infrastructure",
    description: "Adaptive streaming for generated videos.",
    configure: [
      { label: "Library and key", section: "bunny-stream" },
      { label: "Offer it to authors", section: "video-destinations" },
    ],
    credentials: "The library's API key, saved here (encrypted) or in the deployment (BUNNY_STREAM_API_KEY).",
    access: "The Stream library's own key, not the account key.",
    docs: "https://docs.bunny.net",
  },
  {
    id: "email",
    name: "Email delivery",
    group: "infrastructure",
    description: "Sign-up verification, password resets, invitations, contact-form notifications and reports, sent through SMTP, Mailgun or Amazon SES.",
    configure: [
      { label: "Provider and keys", section: "email" },
      { label: "Send a test message", section: "email-test" },
    ],
    credentials: "Keys saved here (encrypted); SMTP_URL in the deployment until a provider is saved.",
  },
  {
    id: "mailchimp",
    name: "Mailchimp",
    group: "infrastructure",
    description: "The newsletter: readers' signups (Mailchimp's double opt-in) and a campaign for each new post, a draft or sent.",
    configure: [
      { label: "API key and audience", section: "mailchimp" },
      { label: "Newsletter settings", section: "newsletter" },
    ],
    credentials: "An API key and audience ID, saved here (key encrypted) or in the deployment (MAILCHIMP_API_KEY, MAILCHIMP_AUDIENCE_ID).",
    access: "A Mailchimp API key (full account access: Mailchimp keys have no scopes); use an account with only this audience if that matters.",
    docs: "https://mailchimp.com/developer/marketing/api/",
  },
  {
    id: "alertmanager",
    name: "Alertmanager",
    group: "infrastructure",
    description: "The cluster's Alertmanager sends SLO and agent alerts to this site, which emails them to the admins.",
    configure: [{ label: "Webhook token", section: "alertmanager" }],
    credentials: "A bearer token, saved here (encrypted) or in the deployment (ALERTMANAGER_WEBHOOK_TOKEN); the same token goes in Alertmanager's webhook receiver.",
    webhook: { path: "/api/alerts/alertmanager", secretEnv: "ALERTMANAGER_WEBHOOK_TOKEN" },
    docs: "https://prometheus.io/docs/alerting/latest/configuration/#webhook_config",
  },
  {
    id: "razorpay",
    name: "Razorpay",
    group: "infrastructure",
    description: "Payments for paid calls on the Hire me page and payment links on invoices.",
    configure: [{ label: "Keys and webhook", section: "razorpay" }],
    credentials: "A key ID, key secret and webhook secret, saved here (secrets encrypted) or in the deployment.",
    access: "API keys (start with rzp_test_ keys).",
    webhook: { path: "/api/razorpay/webhook", secretEnv: "RAZORPAY_WEBHOOK_SECRET" },
    docs: "https://razorpay.com/docs/",
  },
  {
    id: "calcom",
    name: "Cal.com",
    group: "infrastructure",
    description: "Bookings, reschedules and cancellations, shown in Admin → Bookings.",
    configure: [{ label: "Webhook secret", section: "calcom" }],
    credentials: "A webhook signing secret, saved here (encrypted) or in the deployment (CAL_WEBHOOK_SECRET).",
    webhook: { path: "/api/cal/webhook", secretEnv: "CAL_WEBHOOK_SECRET" },
    docs: "https://cal.com/docs",
  },
  {
    id: "practice-executor",
    name: "Python practice executor",
    group: "infrastructure",
    description: "The sandboxed code runner behind Run and Submit in Python practice.",
    configure: [{ label: "Practice", href: "/admin/practice" }],
    credentials: "An address and token in the deployment's Secret (PRACTICE_EXECUTOR_URL, PRACTICE_EXECUTOR_TOKEN).",
  },

  // Sign-in & security
  {
    id: "google-sign-in",
    name: "Google sign-in",
    group: "identity",
    description: "Readers sign in or register with their Google account.",
    configure: [{ label: "OAuth app", section: "social" }],
    credentials: "A client ID and secret, saved here (secret encrypted) or in the deployment.",
    access: "OAuth scopes openid, email and profile; authorization code with PKCE.",
    docs: "https://developers.google.com/identity/protocols/oauth2",
  },
  {
    id: "github-sign-in",
    name: "GitHub sign-in",
    group: "identity",
    description: "Readers sign in or register with their GitHub account.",
    configure: [{ label: "OAuth app", section: "social" }],
    credentials: "A client ID and secret, saved here (secret encrypted) or in the deployment.",
    access: "OAuth scope user:email only.",
    docs: "https://docs.github.com/en/apps/oauth-apps",
  },
  {
    id: "turnstile",
    name: "Cloudflare Turnstile",
    group: "identity",
    description: "Human verification on sign-in, sign-up, comments and the contact form.",
    configure: [{ label: "Site and secret keys", section: "turnstile" }],
    credentials: "A site key (public) and secret key, saved here (secret encrypted) or in the deployment.",
    docs: "https://developers.cloudflare.com/turnstile/",
  },
];

export type IntegrationId = (typeof INTEGRATIONS_CATALOGUE)[number]["id"];

const BY_ID = new Map(INTEGRATIONS_CATALOGUE.map((i) => [i.id, i]));
export const integrationDef = (id: string): IntegrationDef | undefined => BY_ID.get(id);

/** The integrations the site can use (not `unavailable`). */
export const AVAILABLE_INTEGRATIONS = INTEGRATIONS_CATALOGUE.filter((i) => !i.unavailable);

/**
 * The connections each Settings category uses, shown at the top of its pages ("Connections used here") with their
 * status and a link to Integrations: the category refers to them and keeps no credential of its own.
 */
export const CATEGORY_INTEGRATIONS: Partial<Record<SettingsCategoryId, string[]>> = {
  editorial: ["litellm", "seo-agent", "x-api", "gsc", "ga4", "dataforseo", "rag", "reddit", "content-sources", "calendars"],
  "ai-seo": ["litellm", "seo-agent", "rag", "embeddings", "gsc", "ga4", "pagespeed"],
  access: ["google-sign-in", "github-sign-in", "turnstile"],
  email: ["email", "mailchimp"],
  storage: ["media-storage", "cloudflare-stream", "mux", "bunny-stream"],
  payments: ["razorpay", "calcom"],
  practice: ["practice-executor", "litellm"],
  system: ["cloudflare", "media-storage", "gsc", "ga4"],
};

/** The categories that use an integration (CATEGORY_INTEGRATIONS read the other way). */
export function categoriesUsing(id: string): SettingsCategoryId[] {
  return (Object.entries(CATEGORY_INTEGRATIONS) as [SettingsCategoryId, string[]][]).filter(([, ids]) => ids.includes(id)).map(([c]) => c);
}
