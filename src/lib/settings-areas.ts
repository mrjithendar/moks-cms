/**
 * Where every setting of the admin lives: one Settings area (`/admin/settings`), in categories, each category a list of
 * sections (owner, 2026-11-26: "reorganize all CMS settings into one centralized settings experience").
 *
 * Since D-169 (owner brief 2026-12-04, "Admin Settings: unified vertical navigation") Admin settings is one workspace:
 * its categories are the groups of a vertical navigation under the SETTINGS_GROUPS headings, and a category's page draws
 * all of its sections one after the other (Integrations: a directory whose rows open their form in place). The content
 * categories are the Editorial calendar's (D-164, D-166).
 *
 * A section is one form (or one group of forms that save together) and has ONE address:
 * `/admin/settings/<category>?section=<id>`, or `/admin/settings/<category>/<part>?section=<id>` for a section on a page
 * of its own inside its category (SETTINGS_PARTS, D-317). Section ids are unique across all categories, so an old address only needs
 * the section id to find its new home (OLD_ADDRESSES below). Feature pages (Users, Cache, Payments, Practice…) keep
 * their records and operations and link here; they hold no settings of their own (docs/SETTINGS.md, rule 2).
 *
 * The forms themselves are unchanged: the same server actions, the same stores (docs/SETTINGS.md section 1). Only where
 * they are drawn changed. The Appearance editor stays the one home of the site's design and identity (one shared draft,
 * preview and Publish); its sections are listed under General, linking to it.
 *
 * Ownership (owner brief 2026-12-04, D-154): every form that holds a credential for an outside service is a section of
 * Integrations (tests/integrations-directory.test.ts enforces it for every secret field); the other categories show
 * the connections they use (lib/integration-catalogue.ts CATEGORY_INTEGRATIONS) and link there.
 *
 * Pure and dependency-free: the admin layout and menu (lib/admin-menu.ts), the Settings pages, the redirects, the user
 * guide and the tests import it. What each section draws is in app/admin/settings/sections/index.ts.
 */

import type { MenuIconName } from "./admin-menu";
import { editorialPageOfRegistrySection, type EditorialSettingsPageId } from "./editorial-settings-layout";

export type SettingsCategoryId =
  | "general"
  | "content"
  | "editorial"
  | "access"
  | "payments"
  | "appearance"
  | "integrations"
  | "email"
  | "ai-seo"
  | "storage"
  | "security"
  | "system"
  | "practice";

export type SettingsGroupId = "site" | "connections" | "platform";

/**
 * The headings Admin settings lists its categories under (D-169): in its vertical navigation, and in the menu's
 * Settings group. The content categories are the Editorial calendar's and are not listed under any of them.
 */
export const SETTINGS_GROUPS: readonly { id: SettingsGroupId; label: string; icon: MenuIconName }[] = [
  { id: "site", label: "Site & people", icon: "settings" },
  { id: "connections", label: "Connections & AI", icon: "plug" },
  { id: "platform", label: "Security & operations", icon: "tools" },
];

export type SettingsCategory = {
  id: SettingsCategoryId;
  label: string;
  description: string;
  /** The heading it is listed under in Admin settings' navigation and in the menu (SETTINGS_GROUPS). */
  group: SettingsGroupId;
  icon: MenuIconName;
};

/**
 * The headings a category's sections are listed under, in order (D-149 for Editorial calendar; D-154 for the others).
 * A category without an entry lists its sections without headings. Ids are unique within their category only.
 */
export const SETTINGS_SUBGROUPS = {
  editorial: [
    { id: "discovery", label: "Topic discovery" },
    { id: "planning", label: "Editorial planning" },
    { id: "generation", label: "Article generation" },
    { id: "publishing", label: "Publishing & scheduling" },
    { id: "promotion", label: "Promotion" },
    { id: "reports", label: "Reports & history" },
  ],
  integrations: [
    { id: "google", label: "Google & measurement" },
    { id: "social", label: "Social & publishing" },
    { id: "ai", label: "AI & model gateway" },
    { id: "agents", label: "Agents, tools & automation" },
    { id: "sources", label: "Content & research sources" },
    { id: "infrastructure", label: "Infrastructure & commerce" },
    { id: "identity", label: "Sign-in & security" },
  ],
  "ai-seo": [
    { id: "ai", label: "AI configuration" },
    { id: "lab", label: "MOKS-Labs" },
    { id: "seo", label: "SEO intelligence" },
    { id: "search", label: "Search engine controls" },
    { id: "ml", label: "ML & retrieval" },
  ],
} as const satisfies Partial<Record<SettingsCategoryId, readonly { id: string; label: string }[]>>;

type SubgroupsOf<C> = C extends keyof typeof SETTINGS_SUBGROUPS ? (typeof SETTINGS_SUBGROUPS)[C][number]["id"] : never;
export type SettingsSubgroup = SubgroupsOf<keyof typeof SETTINGS_SUBGROUPS>;

/** Editorial calendar's headings (D-149, regrouped by D-154). */
export const EDITORIAL_SUBGROUPS = SETTINGS_SUBGROUPS.editorial;
export type EditorialSubgroup = SubgroupsOf<"editorial">;

/** The headings of a category, in order (empty when it has none). */
export const subgroupsOf = (category: SettingsCategoryId): readonly { id: string; label: string }[] => (SETTINGS_SUBGROUPS as Partial<Record<SettingsCategoryId, readonly { id: string; label: string }[]>>)[category] ?? [];

/** The heading of a subgroup id within its category ("" when it has none). */
export const subgroupLabel = (category: SettingsCategoryId, id: string | undefined) => (id ? (subgroupsOf(category).find((g) => g.id === id)?.label ?? "") : "");

export type SettingsSectionDef = {
  id: string;
  label: string;
  category: SettingsCategoryId;
  /** One line under the section's name in the Settings overview and its search. */
  description: string;
  /** More words the Settings search finds it by (field names, products, old page names). */
  keywords?: string[];
  /** Drawn only while this optional module is set up (lib/modules.ts); the SEO agent owns these settings. */
  module?: "seo-agent";
  /** The heading a section is listed under inside its category (SETTINGS_SUBGROUPS of its category). */
  subgroup?: SettingsSubgroup;
};

export const SETTINGS_PATH = "/admin/settings";

/**
 * In menu and list order (owner brief 2026-12-04, D-154). Integrations is the one home of every connection to an outside
 * service and its credentials; Editorial calendar and AI & SEO use those connections and hold none of their own.
 */
export const SETTINGS_CATEGORIES: SettingsCategory[] = [
  { id: "general", label: "General", description: "The site's name, description, time zone, date format, contact details, features and maintenance mode, as readers see them now. They are part of the site's design: edited in Appearance → General with a live preview, then published.", group: "site", icon: "settings" },
  { id: "content", label: "Content & publishing", description: "Content types and taxonomy, post defaults, members-only articles, comments and moderation, and title and meta templates. Automated editorial workflows are in Editorial calendar.", group: "site", icon: "posts" },
  { id: "editorial", label: "Editorial calendar", description: "The editorial workflow from topic to promotion: topic discovery, planning, article and image generation, publishing and scheduling, promotion, and reports and history. It uses the connections in Integrations and stores no credentials of its own.", group: "site", icon: "editorial" },
  { id: "access", label: "Users & access", description: "How people sign in, whether readers can register, profile pictures, and where users, roles and API keys are managed. Sign-in providers and human verification are connected in Integrations.", group: "site", icon: "users" },
  { id: "payments", label: "Billing & payments", description: "Who invoices are from and what a new invoice starts with. The invoices and the payments received are records on their own pages; Razorpay and Cal.com are connected in Integrations.", group: "site", icon: "billing" },
  { id: "appearance", label: "Appearance & theme", description: "Branding, header, menus, footer, typography and the light and dark colours, the homepage and the blog layout. The design is one draft in the Appearance editor: changed with a live preview and published all at once.", group: "site", icon: "appearance" },
  { id: "integrations", label: "Integrations", description: "Every connection to an outside service in one place: credentials, connection status, tests and errors. Other settings refer to these connections and never hold credentials of their own.", group: "connections", icon: "plug" },
  { id: "email", label: "Email & notifications", description: "Who the site's email comes from, which notifications it sends, and a test message. The delivery provider and its keys are connected in Integrations.", group: "connections", icon: "inbox" },
  { id: "ai-seo", label: "AI & SEO", description: "How the site uses AI and SEO: agent limits and run history, Ask the Blog, MCP access, SEO analysis and scoring, search engine controls, and ML and retrieval. Models, keys and budgets stay in LiteLLM.", group: "connections", icon: "ai" },
  { id: "storage", label: "Media & storage", description: "Where generated videos may go, and moving media off the old S3 bucket. The storage bucket and the video services are connected in Integrations.", group: "connections", icon: "media" },
  { id: "security", label: "Security & privacy", description: "How sign-in is protected, how long sessions last, API keys, the audit log, privacy requests and how long data is kept: what is in effect now, and where each is changed.", group: "platform", icon: "shield" },
  { id: "system", label: "System & operations", description: "Backups, what is purged from the Cloudflare cache when content changes, and how Search Console and GA4 data is synced and kept; and the tools that look after the site.", group: "platform", icon: "tools" },
  { id: "practice", label: "Python practice", description: "Code execution, quotas, the AI tutor, the leaderboard and retention.", group: "platform", icon: "practice" },
];

const AGENT = "seo-agent" as const;

/** Every section, grouped by category in list order, and inside a category by heading. */
export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  // General
  { id: "site", label: "Site identity", category: "general", description: "Site name, description, time zone, date format, contact details, features and maintenance mode.", keywords: ["site name", "tagline", "description", "timezone", "time zone", "site url", "date format", "contact", "social", "registration", "sign-up", "comments", "maintenance", "preferences"] },

  // Content & publishing
  { id: "content-structure", label: "Content types & defaults", category: "content", description: "The content types and collections, categories and tags, and what a new post starts with.", keywords: ["content types", "collections", "categories", "tags", "taxonomy", "default author", "default status", "draft", "permalink", "slug", "canonical", "article defaults"] },
  { id: "members", label: "Members-only articles", category: "content", description: "How much of a members-only article everyone can read.", keywords: ["paywall", "preview", "members", "subscribers"] },
  { id: "comments", label: "Comments & moderation", category: "content", description: "Whether readers can comment, whether new comments need approval, and how long they can be edited.", keywords: ["comments", "discussion", "moderation", "approval", "review", "edit window"] },
  { id: "title-templates", label: "Titles & meta templates", category: "content", description: "How page titles and meta descriptions are built for each kind of page.", keywords: ["title template", "meta description", "separator", "home title", "seo title", "formatting"] },

  // Editorial calendar
  { id: "topic-discovery", label: "Topic discovery", category: "editorial", subgroup: "discovery", description: "What topic discovery reads, every hour: X trends and searches (with which endpoints this account may call), DataForSEO keyword ideas, the content sources' stories, Search Console gaps and content ideas; each source's rate limit and state; spam filters; Run now and the last runs.", keywords: ["discovery", "trends", "trending", "x", "twitter", "woeid", "search", "engagement", "spam", "bots", "news", "topics", "candidates", "capabilities", "access level", "rss", "sources"], module: AGENT },
  { id: "x-topic-spikes", label: "X topic spikes", category: "editorial", subgroup: "discovery", description: "Your topics, the daily hour, the spike ratio and the monthly cap on X requests, and the latest counts.", keywords: ["x", "twitter", "trends", "topic spikes", "monthly cap", "requests", "spike ratio"], module: AGENT },
  { id: "content-fetching", label: "Content fetching", category: "editorial", subgroup: "discovery", description: "How content sources are fetched for the content flows: refresh, timeouts and limits.", keywords: ["sources", "feeds", "rss", "atom", "fetch", "refresh frequency"], module: AGENT },
  { id: "topics", label: "Topics & keyword opportunities", category: "editorial", subgroup: "planning", description: "Extra calendar topics merged into the suggestion engine, and how keyword opportunities are found from search demand.", keywords: ["topics", "keywords", "search demand", "opportunities", "editorial calendar", "custom topics", "planning"], module: AGENT },
  { id: "topic-ranking", label: "Topic ranking", category: "editorial", subgroup: "planning", description: "How valid topics are ranked (fixed weights) and scheduled (at most five a run, or all valid topics): allowed categories and their priority, a lower cap or all valid topics, and the ranked topics with Schedule and Reject.", keywords: ["ranking", "scoring", "weights", "factors", "search volume", "keyword difficulty", "intent", "trend velocity", "engagement", "relevance", "content gap", "freshness", "competition", "evergreen", "priority", "selection", "minimum score", "all valid topics", "per run", "planning crew", "topic model"], module: AGENT },
  { id: "topic-validation", label: "Topic validation", category: "editorial", subgroup: "planning", description: "Rules on top of the Editorial Strategist's verdicts: a valid topic one of your articles already ranks for becomes a suggestion in Content audit (or Technical SEO when several compete) instead of a calendar entry; your demand minimums.", keywords: ["validation", "quality gate", "topic validation", "existing article", "update instead", "cannibalization", "duplicate content", "demand", "impressions", "search volume", "add anyway", "content audit", "technical seo"], module: AGENT },
  { id: "research-checks", label: "Research checks", category: "editorial", subgroup: "generation", description: "How many independent sources an article's research must have read before it is written; otherwise it stops as Research failed. Every calendar article is researched first, then written from the stored brief, then given images. The researcher's output limit (tokens).", keywords: ["research", "output limit", "max tokens", "truncated", "research first", "research brief", "sources", "independent sources", "fact check", "verification", "confirmed", "unconfirmed", "allegations", "breaking news", "research failed"], module: AGENT },
  { id: "ai", label: "AI & drafts", category: "editorial", subgroup: "generation", description: "AI drafting and models for content flows, AI visibility and the crew prompt review.", keywords: ["drafts", "claude", "writer model", "quality", "prompt review", "humanisation", "originality", "templates", "openai"], module: AGENT },
  { id: "media-generation", label: "Image & video generation", category: "editorial", subgroup: "generation", description: "The LiteLLM models behind “Generate” for featured and in-article images and videos, what they offer, and the style presets.", keywords: ["images", "video", "cover image", "featured image", "in-article images", "ai images", "litellm", "presets", "styles", "gemini"] },
  { id: "draft-images", label: "Images in drafts", category: "editorial", subgroup: "generation", description: "How many article images and infographics each calendar draft gets besides its cover.", keywords: ["article images", "infographics", "illustrations", "images per article", "draft images", "pipeline"], module: AGENT },
  { id: "media-limits", label: "Generation limits", category: "editorial", subgroup: "generation", description: "How many images and videos authors and the site may generate, attempts and timeouts.", keywords: ["quota", "rate limit", "images", "video", "concurrency", "retry", "timeout"] },
  { id: "media-ai-label", label: "AI image labels", category: "editorial", subgroup: "generation", description: "Whether the site marks images made by an image model as “AI-generated” for readers.", keywords: ["ai-generated", "label", "disclosure", "transparency", "news", "illustration", "generated images"] },
  { id: "media-alt-text", label: "AI alt text", category: "editorial", subgroup: "generation", description: "The vision model that suggests alt text for images in the media library, and whether it can read images.", keywords: ["alt text", "alternative text", "accessibility", "vision", "describe image", "screen reader", "media library"] },
  { id: "quality-review", label: "Quality review", category: "editorial", subgroup: "publishing", description: "The quality gate before human review: every draft's content, SEO, images (the Visual Auditor) and workflow checks, Ready for review and approval; your image size and duplicate limits.", keywords: ["quality", "quality gate", "validation", "review", "approval", "ready for review", "visual audit", "alt text", "unsupported claims", "fact check", "duplicate content", "image size", "editorial quality reviewer"], module: AGENT },
  { id: "editorial-publishing", label: "Publishing and scheduling", category: "editorial", subgroup: "publishing", description: "The publishing policy (automatic, approval, drafts only), the emergency pause, publishing limits and times, and the preparation lead.", keywords: ["publishing policy", "auto publish", "automatic publishing", "approval", "pause", "emergency stop", "limits", "per day", "per week", "publishing times", "schedule", "preparation", "retry", "news", "editorial calendar"] },
  { id: "stuck-alerts", label: "Stuck items", category: "editorial", subgroup: "publishing", description: "After how many hours an item in a failed or a waiting step is listed on the calendar as stuck, and whether the alert recipients are emailed about it.", keywords: ["stuck", "alert", "stalled", "waiting", "failed", "threshold", "hours", "email", "notification", "pipeline"] },
  { id: "promotion", label: "Promotion", category: "editorial", subgroup: "promotion", description: "Channels, subreddits, link tags and limits for promoting published articles.", keywords: ["reddit", "utm", "share", "social posts", "x", "promotion schedule"] },
  { id: "reports", label: "Reports", category: "editorial", subgroup: "reports", description: "The SEO-AI reports and who receives them.", keywords: ["email report", "recipients", "weekly", "performance"], module: AGENT },
  { id: "editorial-history", label: "History", category: "editorial", subgroup: "reports", description: "Where the history of the editorial workflow is: flow runs, topic discovery runs, generated drafts and images, publishing and the audit log.", keywords: ["history", "runs", "logs", "audit", "generation history", "publishing history", "discovery history"] },

  // Users & access
  { id: "sign-in", label: "Sign-in & registration", category: "access", description: "How people sign in, whether readers can register, and where users, roles and API keys are managed.", keywords: ["sign in", "login", "registration", "sign-up", "users", "roles", "permissions", "api keys", "authentication", "account security"] },
  { id: "avatars", label: "Profile pictures", category: "access", description: "Upload size and dimension limits for profile pictures.", keywords: ["avatar", "photo", "upload"] },

  // Billing & payments
  { id: "invoices", label: "Invoices", category: "payments", description: "Who invoices are from, and what a new invoice starts with.", keywords: ["invoice", "tax", "gst", "vat", "currency", "billing", "business", "payment policy"] },

  // Appearance & theme
  { id: "appearance", label: "Appearance", category: "appearance", description: "Branding (logo, favicon), header, menus, footer, typography and colours, homepage, blog layout, media and the Hire me page.", keywords: ["theme", "logo", "favicon", "branding", "colours", "colors", "fonts", "typography", "menus", "navigation", "header", "footer", "homepage", "blog layout", "customise", "customize", "hire me"] },

  // Integrations
  { id: "integration-directory", label: "All integrations", category: "integrations", description: "Every outside service the site can use, with its connection status, the last check, errors and a test.", keywords: ["integrations", "connections", "status", "health", "test connection", "directory", "credentials"] },
  { id: "search-console", label: "Search Console & GA4", category: "integrations", subgroup: "google", description: "The service account, the Search Console property and GA4 property read, search types, URL Inspection and PageSpeed, and sync health.", keywords: ["gsc", "ga4", "google analytics", "search console", "service account", "property", "url inspection", "pagespeed", "crux"] },
  { id: "bing-webmaster", label: "Bing Webmaster", category: "integrations", subgroup: "google", description: "The Bing Webmaster API key for submitting approved URLs to Bing.", keywords: ["bing", "webmaster", "api key", "indexing", "url submission"] },
  { id: "analytics", label: "Analytics, ads & consent", category: "integrations", subgroup: "google", description: "The GA4 measurement tag, AdSense, consent, ads.txt and Reader Revenue Manager.", keywords: ["ga4", "measurement id", "adsense", "ads", "consent", "ads.txt", "reader revenue manager", "google analytics", "gtag"] },
  { id: "x-api", label: "X API", category: "integrations", subgroup: "social", description: "The X (Twitter) bearer token that topic discovery and X topic spikes use.", keywords: ["x", "twitter", "bearer token", "trends", "topic spikes"] },
  { id: "distribution-channels", label: "Distribution channels", category: "integrations", subgroup: "social", description: "The LinkedIn, X and GitHub accounts and tokens distribution posts as.", keywords: ["linkedin", "x", "twitter", "github", "access token", "author urn", "cross-link", "distribution"] },
  { id: "distribution-settings", label: "Distribution delivery", category: "integrations", subgroup: "social", description: "Whether published articles may be delivered to LinkedIn, X, the newsletter and GitHub, the emergency pause, attempts, timeout and each channel's daily limit.", keywords: ["distribution", "linkedin", "x", "twitter", "github", "rss", "newsletter", "live adapters", "pause", "rate limit", "per day"] },
  { id: "llm", label: "LiteLLM", category: "integrations", subgroup: "ai", description: "The LLM gateway: whether the site reaches it, its aliases, and the keys' budgets and spend (read only; set in LiteLLM).", keywords: ["litellm", "gateway", "llm", "models", "aliases", "budget", "spend", "cost", "anthropic", "claude", "openai", "gemini", "bedrock", "Ollama", "api key", "providers"] },
  { id: "rag-connection", label: "MOKS RAG", category: "integrations", subgroup: "ai", description: "Where the shared moks-rag service is and the bearer token the site uses with it.", keywords: ["moks-rag", "rag", "rag-api", "bearer token", "retrieval"] },
  { id: "embeddings", label: "Embeddings provider", category: "integrations", subgroup: "ai", description: "The embeddings service the SEO agent uses: Ollama or an API, its address, key and timeout.", keywords: ["embeddings", "Ollama", "embeddings api", "vectors"], module: AGENT },
  { id: "seo-agent", label: "SEO agent", category: "integrations", subgroup: "agents", description: "Where the SEO agent (the CrewAI runtime) is, whether it answers, and the services it connects to.", keywords: ["endpoint", "seo agent", "crewai", "runtime", "status", "connections"] },
  { id: "crewai-repository", label: "GitHub configuration repository", category: "integrations", subgroup: "agents", description: "The GitHub repository and token that hold the CrewAI configuration as files.", keywords: ["github", "git", "crewconfig", "token", "repository"], module: AGENT },
  { id: "lab-github", label: "GitHub (Lab experiment code)", category: "integrations", subgroup: "agents", description: "The token approved Lab experiment code is published to its GitHub repository with.", keywords: ["github", "lab", "moks-lab", "token", "experiment code", "publish"] },
  { id: "dataforseo", label: "DataForSEO", category: "integrations", subgroup: "agents", description: "Search volume, keyword difficulty, live rankings and backlinks: on or off, the market, the monthly cap and the jobs.", keywords: ["dataforseo", "keyword volume", "difficulty", "rank tracking", "backlinks", "seo service", "budget"] },
  { id: "calendars", label: "Connected calendars", category: "integrations", subgroup: "sources", description: "The Google Calendar, Microsoft 365 (Outlook / Teams) and iCal calendars the editorial dates can live in: their sign-ins and app passwords, which calendar is in use, sync and import.", keywords: ["calendar", "google calendar", "microsoft 365", "outlook", "teams", "ical", "caldav", "app password", "ics", "feed", "sync", "import"] },
  { id: "cloudflare", label: "Cloudflare", category: "integrations", subgroup: "infrastructure", description: "The Cloudflare zone and the API token the site purges the cache with.", keywords: ["cloudflare", "cache", "purge", "cdn", "zone", "api token"] },
  { id: "media-storage", label: "Cloudflare R2 / Amazon S3", category: "integrations", subgroup: "infrastructure", description: "The bucket for uploads, invoices, backups and the SEO agent's data, and its keys.", keywords: ["r2", "s3", "bucket", "uploads", "cdn", "public url", "storage"] },
  { id: "cloudflare-stream", label: "Cloudflare Stream", category: "integrations", subgroup: "infrastructure", description: "The account, API token and customer code for publishing generated videos to Cloudflare Stream.", keywords: ["stream", "video", "cloudflare"] },
  { id: "mux", label: "Mux", category: "integrations", subgroup: "infrastructure", description: "The access token for publishing generated videos to Mux.", keywords: ["mux", "video"] },
  { id: "bunny-stream", label: "Bunny Stream", category: "integrations", subgroup: "infrastructure", description: "The video library and its API key for publishing generated videos to Bunny Stream.", keywords: ["bunny", "video", "stream"] },
  { id: "email", label: "Email delivery", category: "integrations", subgroup: "infrastructure", description: "The email provider (SMTP, Mailgun or Amazon SES), its keys and the sender it may send as.", keywords: ["smtp", "ses", "mailgun", "sender", "from address", "mail", "email provider"] },
  { id: "mailchimp", label: "Mailchimp", category: "integrations", subgroup: "infrastructure", description: "The API key and audience the newsletter signup and new-post campaigns use.", keywords: ["mailchimp", "newsletter", "audience", "list", "subscribers", "email marketing", "campaigns"] },
  { id: "alertmanager", label: "Alertmanager", category: "integrations", subgroup: "infrastructure", description: "The token the cluster's Alertmanager sends alerts to this site with.", keywords: ["alertmanager", "alerts", "webhook", "token", "prometheus", "slo"] },
  { id: "razorpay", label: "Razorpay", category: "integrations", subgroup: "infrastructure", description: "Keys and webhook secret for paid calls and invoice payments.", keywords: ["payments", "checkout", "webhook", "paid calls"] },
  { id: "calcom", label: "Cal.com", category: "integrations", subgroup: "infrastructure", description: "The webhook secret that lets Cal.com bookings arrive here.", keywords: ["cal.com", "bookings", "calendar", "webhook", "meetings"] },
  { id: "social", label: "Google & GitHub sign-in", category: "integrations", subgroup: "identity", description: "The OAuth apps readers sign in and register with, and whether each is on.", keywords: ["oauth", "google", "github", "login", "client id", "social sign-in", "social login"] },
  { id: "turnstile", label: "Cloudflare Turnstile", category: "integrations", subgroup: "identity", description: "Human verification on sign-in, sign-up and the contact form.", keywords: ["captcha", "turnstile", "bots", "spam", "human verification"] },

  // Email & notifications
  { id: "email-sender", label: "Sender & notifications", category: "email", description: "Who the site's email comes from, and the notifications it sends and who receives them.", keywords: ["sender", "from address", "reply-to", "notifications", "alerts", "recipients", "digest"] },
  { id: "newsletter", label: "Newsletter", category: "email", description: "The signup box after articles and on the homepage, and the Mailchimp campaign a new post gets: none, a draft, or sent at once.", keywords: ["newsletter", "mailchimp", "subscribe", "signup", "email marketing", "campaign", "new post email"] },
  { id: "web-push", label: "Browser notifications", category: "email", description: "Notify readers in their browser when a new post goes live: on or off, the push keys and the number of subscribed browsers.", keywords: ["push", "web push", "notifications", "browser notifications", "vapid", "service worker"] },
  { id: "email-test", label: "Test message", category: "email", description: "Send a test message or a test alert to check delivery.", keywords: ["test email", "delivery", "test alert", "alertmanager"] },

  // AI & SEO
  { id: "agent-limits", label: "Agent limits", category: "ai-seo", subgroup: "ai", description: "Timeouts, concurrency and limits of the agent and its content flows.", keywords: ["timeout", "concurrency", "limits", "execution policy"], module: AGENT },
  { id: "runs", label: "Run history", category: "ai-seo", subgroup: "ai", description: "What is kept of each run, and how long runs and logs are kept.", keywords: ["retention", "logs", "history", "observability", "transcripts"], module: AGENT },
  { id: "ask-the-blog", label: "Ask the Blog", category: "ai-seo", subgroup: "ai", description: "The reader assistant that answers from the site's articles.", keywords: ["ask", "chat", "assistant", "rag", "ai features"], module: AGENT },
  { id: "mcp", label: "MCP", category: "ai-seo", subgroup: "ai", description: "The MCP servers, their connected clients and what they may do.", keywords: ["mcp", "claude desktop", "oauth", "clients", "tools", "access policy"], module: AGENT },
  { id: "lab", label: "Lab", category: "ai-seo", subgroup: "lab", description: "What the fact-check lab can run: its tools, Python sets and npm tools, the tool cache's contents, the emulators and the limits in effect, each with where it is set. Read-only: the values are in Git.", keywords: ["lab", "sandbox", "tool cache", "emulators", "python sets", "npm tools", "mirrors", "buildkit", "research mode", "fact-check", "timeouts"], module: AGENT },
  { id: "lab-switches", label: "Lab switches", category: "ai-seo", subgroup: "lab", description: "Turn Lab features on or off: experiment planning, evidence-backed drafts, media, evidence intake, learning suggestions, evidence reuse, cost forecasts and model trials.", keywords: ["lab", "switches", "feature flags", "planning", "evidence drafts", "media", "learning", "reuse", "cost forecast", "model trials", "optimisation"] },
  { id: "lab-limits", label: "Lab learning and cost limits", category: "ai-seo", subgroup: "lab", description: "How much history Lab learning, cost forecasts and model trials need, and how long reused evidence is valid.", keywords: ["lab", "limits", "window", "sample", "history", "held out", "pairs", "reuse age"] },
  { id: "lab-publishing", label: "Experiment code publishing", category: "ai-seo", subgroup: "lab", description: "Where approved experiment code is published, the GitHub token, and the pause.", keywords: ["lab", "publish", "github", "moks-lab", "repository", "token", "pull request"] },
  { id: "scoring", label: "Scoring & rules", category: "ai-seo", subgroup: "seo", description: "Scores, thresholds and rules of the SEO checks.", keywords: ["weights", "thresholds", "rules", "seo score"], module: AGENT },
  { id: "seo-intel-pauses", label: "SEO intelligence pauses", category: "ai-seo", subgroup: "seo", description: "Emergency pauses for the attention list and AI answer-engine recommendations, and which AI assistants are not asked.", keywords: ["attention", "geo", "ai visibility", "pause", "providers", "chatgpt", "gemini", "perplexity"] },
  { id: "content", label: "Internal links & submission", category: "ai-seo", subgroup: "seo", description: "Internal linking limits and search-engine submission.", keywords: ["internal links", "url inspection", "indexnow", "submission", "content optimisation"], module: AGENT },
  { id: "crawler", label: "Crawler", category: "ai-seo", subgroup: "seo", description: "The technical-health crawler.", keywords: ["crawl", "technical health", "technical seo", "user agent"], module: AGENT },
  { id: "schedules", label: "Schedules", category: "ai-seo", subgroup: "seo", description: "When the SEO jobs run.", keywords: ["cron", "schedule", "daily", "weekly"], module: AGENT },
  { id: "robots", label: "Robots.txt & AI crawlers", category: "ai-seo", subgroup: "search", description: "Allow or block AI answer engines and model training, per-crawler exceptions, extra robots.txt rules and a live preview.", keywords: ["robots", "robots.txt", "ai crawlers", "ai bots", "gptbot", "claudebot", "perplexitybot", "google-extended", "training", "user-agent", "disallow", "crawl-delay", "indexing policy"] },
  { id: "verification", label: "Search engine verification", category: "ai-seo", subgroup: "search", description: "Google Search Console and Bing Webmaster ownership tokens.", keywords: ["google", "bing", "verification", "meta tag"] },
  { id: "indexnow", label: "IndexNow", category: "ai-seo", subgroup: "search", description: "Tell Bing and other IndexNow engines as soon as a post changes.", keywords: ["bing", "yandex", "indexing", "instant indexing"] },
  { id: "indexing-settings", label: "Indexing submissions", category: "ai-seo", subgroup: "search", description: "The emergency pause, attempts and daily quotas for sending approved URLs to IndexNow and Bing.", keywords: ["indexing", "indexnow", "bing", "quota", "pause", "submission", "attempts"] },
  { id: "ml", label: "ML & retrieval", category: "ai-seo", subgroup: "ml", description: "Machine-learning models, ranking and the agent's retrieval.", keywords: ["machine learning", "retrieval", "ranking", "content intelligence"], module: AGENT },
  { id: "rag", label: "Hybrid RAG", category: "ai-seo", subgroup: "ml", description: "The collection published posts are indexed into, the index's state, reindexing and a test search.", keywords: ["moks-rag", "rag", "search", "embeddings", "reindex", "collection", "content indexing"] },
  { id: "claim-verification-pilot", label: "Claim verification pilot", category: "ai-seo", subgroup: "ml", description: "Whether editors can opt a draft into the claim verification pilot, which checks its claims against the knowledge base through moks-rag (KAN-238).", keywords: ["claim verification", "claims", "fact-check", "moks-rag", "pilot", "crewai", "evidence", "KAN-238"] },

  // Media & storage
  { id: "video-destinations", label: "Video destinations", category: "storage", description: "Which destinations generated videos can go to: the media library, Cloudflare Stream, Mux or Bunny Stream.", keywords: ["stream", "mux", "bunny", "video", "video storage"] },
  { id: "move-media", label: "Move media to R2", category: "storage", description: "Copy media still read from the old S3 bucket to R2, or roll back.", keywords: ["migration", "s3", "r2"] },

  // Security & privacy
  { id: "security", label: "Security & privacy", category: "security", description: "How sign-in is protected, sessions, API keys, the audit log, privacy requests and how long data is kept: what is in effect, and where each is changed.", keywords: ["security", "privacy", "password", "password policy", "session", "session length", "sign out", "rate limit", "brute force", "two-factor", "api keys", "audit log", "privacy requests", "gdpr", "data export", "erasure", "retention", "turnstile", "captcha"] },

  // System & operations
  { id: "backups", label: "Backups", category: "system", description: "The backup schedule, encryption and storage bucket.", keywords: ["backup", "schedule", "retention", "encryption", "restore"] },
  { id: "cloudflare-purge", label: "Cache purging", category: "system", description: "What is purged from the Cloudflare cache when content changes.", keywords: ["cloudflare", "cache", "purge", "cdn"] },
  { id: "data", label: "Data sync", category: "system", description: "How far back Search Console and GA4 data is read, how long it is kept, and request limits per sync.", keywords: ["sync", "retention", "trailing days", "row limit", "data synchronisation"], module: AGENT },
  { id: "editorial-timeline", label: "Editorial timeline", category: "system", description: "Whether the Calendar timeline shows each stage's details (model, tokens, duration, outcome).", keywords: ["timeline", "stage details", "lineage", "calendar", "trace"] },
  { id: "agent-slos", label: "Agent SLOs and alert thresholds", category: "system", description: "Each agent SLO's target, window and alert, and the evaluation thresholds, as committed in Git. Read-only: they become the cluster's alert rules.", keywords: ["slo", "sli", "error budget", "burn rate", "alerts", "thresholds", "evaluation", "prometheus", "targets"] },

  // Python practice
  { id: "practice", label: "Python practice", category: "practice", description: "Code execution, quotas, the AI tutor, the leaderboard and retention.", keywords: ["executor", "runtimes", "tutor", "quotas", "leaderboard"] },
];

const BY_ID = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]));
const CATEGORY_BY_ID = new Map(SETTINGS_CATEGORIES.map((c) => [c.id, c]));

/** Section ids renamed with D-112 (image and video generation went to LiteLLM): old links open the new section. */
const RENAMED_SECTIONS: Record<string, string> = { gemini: "media-generation", "image-limits": "media-limits", "video-generation": "media-limits" };

export const settingsSection = (id: string): SettingsSectionDef | undefined => BY_ID.get(RENAMED_SECTIONS[id] ?? id);
export const settingsCategory = (id: string): SettingsCategory | undefined => CATEGORY_BY_ID.get(id as SettingsCategoryId);

/**
 * Category addresses that no longer exist (bookmarks, e-mails, MCP documentation links, the guide) open the category
 * that has their settings now, with the same query, and the section then opens at its own address. AI & models, SEO
 * agent, Assistants and Search & SEO were merged into Editorial calendar on 2026-12-04 (D-149) and are AI & SEO since
 * D-154; Content & publishing is a category again (D-154).
 */
export const CATEGORY_ALIASES: Readonly<Record<string, SettingsCategoryId>> = { ai: "ai-seo", agent: "ai-seo", assistants: "ai-seo", seo: "ai-seo", publishing: "content" };

/** Where an old category address goes now (keeping its query), or null when it is not an old category. */
export function aliasedCategoryHref(id: string, query: Record<string, string | string[] | undefined>): string | null {
  const to = CATEGORY_ALIASES[id];
  if (!to) return null;
  // A section of the category opens on its own page at once (D-317: some are on a page of their own).
  const asked = typeof query.section === "string" ? settingsSection(query.section) : undefined;
  if (asked?.category === to && settingsPartOf(asked)) return settingsSectionTarget(asked.id, query);
  return withQuery(settingsCategoryHref(to), query);
}

/** `href` with `query` added to the query it already has (the values of `query` win). */
function withQuery(href: string, query: Record<string, string | string[] | undefined>): string {
  const [path, search = ""] = href.split("?", 2) as [string, string | undefined];
  const params = new URLSearchParams(search);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    params.delete(k);
    for (const one of Array.isArray(v) ? v : [v]) params.append(k, one);
  }
  const q = params.toString();
  return `${path}${q ? `?${q}` : ""}`;
}

/**
 * Where an address of the Settings area for a content category goes now (D-164): its tab of Calendar → Content
 * settings, with the same query (`?section=`, and `?ok=` / `?error=` after a form saved), so old links, bookmarks and
 * every form's redirect still open the right section. Null for a category that stays in Settings.
 */
export function calendarSettingsTarget(id: SettingsCategoryId, query: Record<string, string | string[] | undefined>): string | null {
  if (!settingsKeptInCalendar(id)) return null;
  const asked = typeof query.section === "string" ? settingsSection(query.section) : undefined;
  return withQuery(query.section ? (asked ? sectionPage(asked) : CALENDAR_SETTINGS_PATH) : settingsCategoryHref(id), query);
}

/**
 * Content settings live in the Editorial calendar only (owner, 2026-12-04, D-164: "all content-related settings live
 * exclusively inside an Editorial Calendar section; Admin Settings must be a completely separate area"). Editorial
 * calendar and Content & publishing are areas of Editorial → Settings (`/admin/calendar/settings`, D-159, D-211): the
 * Settings area does not list them, and their old addresses (`/admin/settings/editorial|content`) open the calendar.
 */
export const CALENDAR_SETTINGS_PATH = "/admin/calendar/settings";
export const CALENDAR_SETTINGS_CATEGORIES: readonly SettingsCategoryId[] = ["editorial", "content"];
export const settingsKeptInCalendar = (id: SettingsCategoryId) => CALENDAR_SETTINGS_CATEGORIES.includes(id);

/**
 * Editorial settings and its sub-pages (D-319): `main` is CALENDAR_SETTINGS_PATH itself, the others are under it
 * (Discovery, Writing, Publishing). lib/editorial-settings-layout.ts says which page draws which section.
 */
export const editorialSettingsPagePath = (id: EditorialSettingsPageId) => (id === "main" ? CALENDAR_SETTINGS_PATH : `${CALENDAR_SETTINGS_PATH}/${id}`);

/** A category's page: `/admin/settings/<id>`, or its tab of Editorial → Settings for the content categories. */
export const settingsCategoryHref = (id: SettingsCategoryId) =>
  settingsKeptInCalendar(id) ? (id === "editorial" ? CALENDAR_SETTINGS_PATH : `${CALENDAR_SETTINGS_PATH}?group=${id}`) : `${SETTINGS_PATH}/${id}`;

/**
 * Pages of their own inside a category (D-317, the owner's request for sub-items instead of long pages): AI & SEO keeps
 * its AI configuration on `/admin/settings/ai-seo` and draws each other heading on a page under it, a sub-item of AI &
 * automation → AI settings in the menu. A section is on the page of its heading (`subgroups`), else on the category's
 * own page. Ids are unique within their category and are the last part of the address.
 */
export type SettingsPart = { id: string; label: string; description: string; subgroups: readonly string[] };
export const SETTINGS_PARTS = {
  "ai-seo": [
    { id: "lab", label: "Lab", description: "MOKS-Labs: which Lab features are on, the learning and cost limits, where approved experiment code is published, the MOKS-Labs branding, and what the lab can run.", subgroups: ["lab"] },
    { id: "seo-rules", label: "SEO rules", description: "How the SEO checks score and judge pages, internal linking and search-engine submission, the technical-health crawler, and when the SEO jobs run.", subgroups: ["seo"] },
    { id: "search-engines", label: "Search engines", description: "What search engines and AI crawlers may read (robots.txt), the ownership tokens of Google and Bing, and IndexNow.", subgroups: ["search"] },
    { id: "ml-retrieval", label: "ML & retrieval", description: "The machine-learning models, ranking and the agent's retrieval, and the Hybrid RAG collection the published posts are indexed into.", subgroups: ["ml"] },
  ],
} as const satisfies Partial<Record<SettingsCategoryId, readonly SettingsPart[]>>;

/** A category's pages of their own, in order (empty when it has none). */
export const settingsPartsOf = (category: SettingsCategoryId): readonly SettingsPart[] => (SETTINGS_PARTS as Partial<Record<SettingsCategoryId, readonly SettingsPart[]>>)[category] ?? [];

/** One page of a category by its id. */
export const settingsPart = (category: SettingsCategoryId, id: string): SettingsPart | undefined => settingsPartsOf(category).find((p) => p.id === id);

/** The page of its category a section is drawn on (undefined: the category's own page). */
export const settingsPartOf = (s: SettingsSectionDef): SettingsPart | undefined => (s.subgroup ? settingsPartsOf(s.category).find((p) => p.subgroups.includes(s.subgroup!)) : undefined);

/** A page of a category: `/admin/settings/<category>/<part>`. */
export const settingsPartHref = (category: SettingsCategoryId, part: string) => `${SETTINGS_PATH}/${category}/${part}`;

/**
 * The page that opens one section with `?section=<id>` (no query of its own): its category's, or its part's (D-317),
 * or for a content section the page of Editorial settings that draws it (D-319).
 */
function sectionPage(s: SettingsSectionDef): string {
  if (settingsKeptInCalendar(s.category)) return editorialSettingsPagePath(editorialPageOfRegistrySection(s.id) ?? "main");
  const part = settingsPartOf(s);
  return part ? settingsPartHref(s.category, part.id) : `${SETTINGS_PATH}/${s.category}`;
}

/**
 * The address of a section, and optionally of an element in it: `/admin/settings/integrations?section=social#…`. Throws for
 * an unknown id, so a link to a section that does not exist fails in the tests, not in front of an admin.
 */
export function settingsHref(id: string, anchor?: string): string {
  const s = BY_ID.get(id);
  if (!s) throw new Error(`Unknown settings section ${id}`);
  return `${sectionPage(s)}?section=${encodeURIComponent(id)}${anchor ? `#${anchor}` : ""}`;
}

/**
 * A section's address with the rest of `query` kept (`?ok=` / `?error=` after a form saved, `?q=`…): where a settings
 * page sends a section it does not draw, so the message still shows in the section it came from.
 */
export function settingsSectionTarget(id: string, query: Record<string, string | string[] | undefined>): string {
  const rest = Object.fromEntries(Object.entries(query).filter(([k]) => k !== "section"));
  return withQuery(settingsHref(id), rest);
}

/** What a person can see: the module's sections only while it is set up. */
export type SettingsVisibility = { seoAgent: boolean };

export const sectionVisible = (s: SettingsSectionDef, v: SettingsVisibility) => !s.module || (s.module === "seo-agent" && v.seoAgent);

/** The sections of a category, in order, that are visible. */
export const sectionsOf = (category: SettingsCategoryId, v: SettingsVisibility) => SETTINGS_SECTIONS.filter((s) => s.category === category && sectionVisible(s, v));

/**
 * The Settings area's categories with at least one visible section, each with its visible sections. The content
 * categories are the calendar's (CALENDAR_SETTINGS_CATEGORIES) and are not listed in Settings.
 */
export function visibleCategories(v: SettingsVisibility): (SettingsCategory & { sections: SettingsSectionDef[] })[] {
  return SETTINGS_CATEGORIES.filter((c) => !settingsKeptInCalendar(c.id))
    .map((c) => ({ ...c, sections: sectionsOf(c.id, v) }))
    .filter((c) => c.sections.length > 0);
}

/**
 * The menu's Settings group: one entry per visible category of Admin settings, in its order (D-169: there is no
 * overview page any more; `/admin/settings` opens General).
 */
export function settingsMenuItems(v: SettingsVisibility): { href: string; label: string; section: string }[] {
  return visibleCategories(v).map((c) => ({ href: settingsCategoryHref(c.id), label: `${c.label} settings`, section: "Settings" }));
}

/** The category `/admin/settings` opens, and any address that names no category Admin settings has (D-169). */
export const DEFAULT_SETTINGS_CATEGORY: SettingsCategoryId = "general";

/** The element a section is drawn in on a page that stacks a group's sections; `?section=<id>` scrolls to it (D-166, D-169). */
export const settingsSectionAnchor = (sectionId: string) => `section-${sectionId}`;

// --- Old addresses ------------------------------------------------------------------------------------------------

/**
 * Settings pages before 2026-11-26 → the section that holds their settings now. Keyed by the old path, then by the old
 * `?section=` (or `?tab=`) value; "" is the page opened without one. The old pages redirect with `movedTo`, so
 * bookmarks, the guide's old links and e-mails still open the right form.
 */
export const OLD_ADDRESSES: Record<string, Record<string, string>> = {
  "/admin/integrations": {
    "": "integration-directory",
    social: "social",
    "social-title": "social",
    turnstile: "turnstile",
    indexnow: "indexnow",
    "indexnow-title": "indexnow",
    verification: "verification",
    analytics: "analytics",
    "search-console": "search-console",
    gemini: "media-generation",
    "gemini-title": "media-generation",
    "image-limits": "media-limits",
    "video-generation": "media-limits",
    rag: "rag",
    "seo-agent": "seo-agent",
  },
  "/admin/storage": { "": "media-storage", media: "media-storage", "video-destinations": "video-destinations", move: "move-media" },
  "/admin/email": { "": "email", provider: "email", test: "email-test" },
  // AI & SEO → Settings (/admin/automation, "Automation & AI" before 2026-11-21) and the ids merged on 2026-11-23.
  "/admin/automation": {
    "": "seo-agent",
    overview: "seo-agent",
    "agent-limits": "agent-limits",
    runs: "runs",
    llm: "llm",
    "llm-providers": "llm",
    "llm-budget": "llm",
    ai: "ai",
    ml: "ml",
    "ask-the-blog": "ask-the-blog",
    mcp: "mcp",
    "mcp-access": "mcp",
    // "Data sources" held the Google properties, sync, DataForSEO and X topic spikes until D-154; the properties are
    // the first thing it showed, and are in Search Console & GA4 now.
    data: "search-console",
    schedules: "schedules",
    scoring: "scoring",
    content: "content",
    crawler: "crawler",
    reports: "reports",
  },
  "/admin/invoices/settings": { "": "invoices" },
};

/** The element an old merged section id scrolled to, kept so its bookmark still lands on the right card. */
const OLD_ANCHORS: Record<string, string> = { "mcp-access": "mcp-clients-h" };

/**
 * Where an old settings address now lives, with the rest of its query (?q=, &scope=, ?ok=…) kept. `section` is the old
 * page's `?section=`; an unknown one opens the page's first section.
 */
export function movedTo(oldPath: string, query: Record<string, string | string[] | undefined>): string {
  const map = OLD_ADDRESSES[oldPath];
  if (!map) throw new Error(`Not an old settings address: ${oldPath}`);
  const old = typeof query.section === "string" ? query.section : "";
  const id = map[old] ?? map[""]!;
  const params = new URLSearchParams();
  params.set("section", id);
  for (const [k, v] of Object.entries(query)) {
    if (k === "section" || v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) params.append(k, one);
  }
  const anchor = OLD_ANCHORS[old];
  return `${sectionPage(BY_ID.get(id)!)}?${params.toString()}${anchor ? `#${anchor}` : ""}`;
}

// --- Search -------------------------------------------------------------------------------------------------------

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** Sections whose name, category, description or keywords (and `extra` words, e.g. field labels) contain every word typed. */
export function searchSettings<T extends SettingsSectionDef>(sections: readonly T[], text: string, extra: Record<string, string[]> = {}): T[] {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return sections.filter((s) => {
    const hay = fold([s.label, CATEGORY_BY_ID.get(s.category)?.label ?? "", s.description, ...(s.keywords ?? []), ...(extra[s.id] ?? [])].join(" "));
    return words.every((w) => hay.includes(w));
  });
}
