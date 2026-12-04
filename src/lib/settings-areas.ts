/**
 * Where every setting of the admin lives: one Settings area (`/admin/settings`), in categories, each category a list of
 * sections (owner, 2026-11-26: "reorganize all CMS settings into one centralized settings experience").
 *
 * A section is one form (or one group of forms that save together) and has ONE address:
 * `/admin/settings/<category>?section=<id>`. Section ids are unique across all categories, so an old address only needs
 * the section id to find its new home (OLD_ADDRESSES below). Feature pages (Users, Cache, Payments, Practice…) keep
 * their records and operations and link here; they hold no settings of their own (docs/SETTINGS.md, rule 2).
 *
 * The forms themselves are unchanged: the same server actions, the same stores (docs/SETTINGS.md section 1). Only where
 * they are drawn changed. The Appearance editor stays the one home of the site's design and identity (one shared draft,
 * preview and Publish); its sections are listed under General, linking to it.
 *
 * Pure and dependency-free: the admin layout and menu (lib/admin-menu.ts), the Settings pages, the redirects, the user
 * guide and the tests import it. What each section draws is in app/admin/settings/sections/index.ts.
 */

import type { MenuIconName } from "./admin-menu";

export type SettingsCategoryId =
  | "general"
  | "access"
  | "email"
  | "storage"
  | "payments"
  | "editorial"
  | "integrations"
  | "practice"
  | "system";

export type SettingsGroupId = "core" | "delivery" | "ai-search" | "extensions";

export const SETTINGS_GROUPS: readonly { id: SettingsGroupId; label: string; icon: MenuIconName }[] = [
  { id: "core", label: "Core & site", icon: "settings" },
  { id: "delivery", label: "Delivery & commerce", icon: "billing" },
  { id: "ai-search", label: "AI & search", icon: "ai" },
  { id: "extensions", label: "Extensions & system", icon: "tools" },
];

export type SettingsCategory = {
  id: SettingsCategoryId;
  label: string;
  description: string;
  /** Logical parent group used for collapsible grouping in the Settings sidebar, overview, and admin menu. */
  group: SettingsGroupId;
  icon: MenuIconName;
};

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
  /** The heading a section is listed under inside its category (Editorial calendar's nine headings, D-149). */
  subgroup?: EditorialSubgroup;
  /** Pin to the Frequently used strip at the top of the Settings overview. */
  pinned?: boolean;
};

export const SETTINGS_PATH = "/admin/settings";

/**
 * Settings → Editorial calendar holds every AI & SEO setting (D-149, owner brief 2026-12-04), listed under these
 * headings in this order. Sections keep their ids and stores; only their place changed.
 */
export const EDITORIAL_SUBGROUPS = [
  { id: "automation", label: "General automation" },
  { id: "social", label: "Social media and trend sources" },
  { id: "news", label: "News discovery" },
  { id: "seo", label: "SEO and keyword research" },
  { id: "ml", label: "ML and topic ranking" },
  { id: "articles", label: "Article generation" },
  { id: "images", label: "Image generation" },
  { id: "publishing", label: "Publishing and scheduling" },
  { id: "monitoring", label: "Notifications and monitoring" },
] as const;
export type EditorialSubgroup = (typeof EDITORIAL_SUBGROUPS)[number]["id"];
const SUBGROUP_LABEL = new Map<string, string>(EDITORIAL_SUBGROUPS.map((g) => [g.id, g.label]));
/** The heading of a subgroup id ("" when it has none). */
export const subgroupLabel = (id: string | undefined) => (id ? (SUBGROUP_LABEL.get(id) ?? "") : "");

/** In menu and list order. */
export const SETTINGS_CATEGORIES: SettingsCategory[] = [
  { id: "general", label: "General", description: "The site's name, tagline, time zone, contact details and look. They are part of the site's design: edited in Appearance, then published.", group: "core", icon: "settings" },
  { id: "access", label: "Users & access", description: "How readers and staff sign in, human verification, members-only articles and profile pictures.", group: "core", icon: "users" },
  { id: "email", label: "Email", description: "Outgoing email: the provider and sender, and a test message.", group: "delivery", icon: "inbox" },
  { id: "storage", label: "Media & storage", description: "Where media, invoices, backups and generated videos are stored.", group: "delivery", icon: "media" },
  { id: "payments", label: "Payments & bookings", description: "Razorpay for paid calls and invoices, invoice details, and Cal.com bookings.", group: "delivery", icon: "billing" },
  { id: "editorial", label: "Editorial calendar", description: "Every AI and SEO setting in one place: the LLM gateway and the SEO agent, trend and news sources, SEO data, ML, article and image generation, publishing and reports. Connection status and tests are at the top.", group: "ai-search", icon: "editorial" },
  { id: "integrations", label: "Integrations", description: "Analytics, ads, consent and Reader Revenue Manager.", group: "extensions", icon: "more" },
  { id: "practice", label: "Practice", description: "Python practice: code execution, quotas, the AI tutor and retention.", group: "extensions", icon: "practice" },
  { id: "system", label: "System", description: "Backups and the Cloudflare cache in front of the site.", group: "extensions", icon: "tools" },
];

const GROUP_BY_ID = new Map(SETTINGS_GROUPS.map((g) => [g.id, g]));

/** Display metadata for a category's parent group. */
export const settingsGroupMeta = (id: SettingsGroupId) => GROUP_BY_ID.get(id)!;

/** Group categories into contiguous runs by parent group, preserving order. */
export function groupSettingsCategories<T extends { group?: SettingsGroupId }>(
  categories: readonly T[],
): { group: SettingsGroupId | ""; label: string; icon?: MenuIconName; categories: T[] }[] {
  const runs: { group: SettingsGroupId | ""; label: string; icon?: MenuIconName; categories: T[] }[] = [];
  for (const c of categories) {
    const g = c.group ?? "";
    const last = runs.at(-1);
    if (last && last.group === g) {
      last.categories.push(c);
    } else {
      const meta = g ? GROUP_BY_ID.get(g) : undefined;
      runs.push({ group: g, label: meta?.label ?? "", icon: meta?.icon, categories: [c] });
    }
  }
  return runs;
}

const AGENT = "seo-agent" as const;

/** Every section, grouped by category in list order. */
export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  { id: "site", label: "Site identity", category: "general", description: "Site name, tagline, time zone, date format, contact, features and maintenance mode.", keywords: ["site name", "tagline", "timezone", "time zone", "date format", "contact", "social", "registration", "sign-up", "comments", "maintenance"], pinned: true },
  { id: "appearance", label: "Appearance", category: "general", description: "Branding, header, menus, footer, typography and colours, homepage, blog, media and the Hire me page.", keywords: ["theme", "logo", "favicon", "colours", "colors", "fonts", "menus", "footer", "homepage", "customise", "customize", "hire me"], pinned: true },

  { id: "social", label: "Social sign-in", category: "access", description: "Sign-in and registration with Google and GitHub.", keywords: ["oauth", "google", "github", "login", "client id"], pinned: true },
  { id: "turnstile", label: "Human verification", category: "access", description: "Cloudflare Turnstile on sign-in, sign-up and the contact form.", keywords: ["captcha", "turnstile", "bots", "spam"] },
  { id: "members", label: "Members-only articles", category: "access", description: "How much of a members-only article everyone can read.", keywords: ["paywall", "preview", "members"] },
  { id: "avatars", label: "Profile pictures", category: "access", description: "Upload size and dimension limits for profile pictures.", keywords: ["avatar", "photo", "upload"] },

  { id: "email", label: "Provider", category: "email", description: "The email provider and the sender address.", keywords: ["smtp", "ses", "resend", "postmark", "sender", "from address", "mail"], pinned: true },
  { id: "email-test", label: "Test message", category: "email", description: "Send a test message to check delivery.", keywords: ["test email", "delivery"] },

  { id: "media-storage", label: "Media storage", category: "storage", description: "Cloudflare R2 or Amazon S3 for uploads, invoices, backups and the SEO agent's data.", keywords: ["r2", "s3", "bucket", "uploads", "cdn", "public url"], pinned: true },
  { id: "video-destinations", label: "Video destinations", category: "storage", description: "Where generated videos can go: the media library, Cloudflare Stream, Mux or Bunny Stream.", keywords: ["stream", "mux", "bunny", "video"] },
  { id: "move-media", label: "Move media to R2", category: "storage", description: "Copy media still read from the old S3 bucket to R2, or roll back.", keywords: ["migration", "s3", "r2"] },

  { id: "razorpay", label: "Razorpay", category: "payments", description: "Keys and webhook secret for paid calls and invoice payments.", keywords: ["payments", "checkout", "webhook", "paid calls"] },
  { id: "invoices", label: "Invoices", category: "payments", description: "Who invoices are from, and what a new invoice starts with.", keywords: ["invoice", "tax", "gst", "vat", "currency", "billing", "business"] },
  { id: "calcom", label: "Cal.com bookings", category: "payments", description: "The webhook secret that lets Cal.com bookings arrive here.", keywords: ["cal.com", "bookings", "calendar", "webhook", "meetings"] },

  { id: "llm", label: "LiteLLM", category: "editorial", subgroup: "automation", description: "The LLM gateway: whether the site reaches it, its aliases, and the keys' budgets and spend (read only; set in LiteLLM).", keywords: ["litellm", "gateway", "llm", "models", "aliases", "budget", "spend", "cost", "anthropic", "claude", "openai", "gemini", "api key", "providers"], pinned: true },
  { id: "seo-agent", label: "Connection", category: "editorial", subgroup: "automation", description: "Where the SEO agent is, whether it answers, and the services it connects to.", keywords: ["endpoint", "seo agent", "crewai", "status", "connections"] },
  { id: "agent-limits", label: "Agent limits", category: "editorial", subgroup: "automation", description: "Timeouts, concurrency and limits of the agent and its content flows.", keywords: ["timeout", "concurrency", "limits"], module: AGENT },
  { id: "runs", label: "Run history", category: "editorial", subgroup: "automation", description: "How long runs and logs are kept.", keywords: ["retention", "logs", "history"], module: AGENT },
  { id: "crewai-repository", label: "Configuration repository", category: "editorial", subgroup: "automation", description: "The GitHub repository that holds the CrewAI configuration as files.", keywords: ["github", "git", "crewconfig", "token", "repository"], module: AGENT },
  { id: "mcp", label: "MCP", category: "editorial", subgroup: "automation", description: "The MCP servers, their connected clients and access.", keywords: ["mcp", "claude desktop", "oauth", "clients", "tools"], module: AGENT },
  { id: "ask-the-blog", label: "Ask the Blog", category: "editorial", subgroup: "automation", description: "The reader assistant that answers from the site's articles.", keywords: ["ask", "chat", "assistant", "rag"], module: AGENT },
  { id: "x-api", label: "X API", category: "editorial", subgroup: "social", description: "The X (Twitter) bearer token that X topic spikes count posts with.", keywords: ["x", "twitter", "bearer token", "trends", "topic spikes"] },
  { id: "promotion", label: "Promotion", category: "editorial", subgroup: "social", description: "Channels, subreddits, link tags and limits for promoting articles, and the Reddit connection.", keywords: ["reddit", "utm", "share", "social posts"] },
  { id: "topic-discovery", label: "Topic discovery", category: "editorial", subgroup: "news", description: "What topic discovery reads: X trends and searches (with which endpoints this account may call), the content sources' stories, Search Console gaps and content ideas; spam filters; Run now and the last runs.", keywords: ["discovery", "trends", "trending", "x", "twitter", "woeid", "search", "engagement", "spam", "bots", "news", "topics", "candidates", "capabilities", "access level"], module: AGENT },
  { id: "content-fetching", label: "Content fetching", category: "editorial", subgroup: "news", description: "How content sources are fetched for the content flows.", keywords: ["sources", "feeds", "rss", "fetch"], module: AGENT },
  { id: "verification", label: "Search engine verification", category: "editorial", subgroup: "seo", description: "Google Search Console and Bing Webmaster ownership tokens.", keywords: ["google", "bing", "verification", "meta tag"] },
  { id: "search-console", label: "Search Console & GA4", category: "editorial", subgroup: "seo", description: "Whether Search Console and GA4 data can be read.", keywords: ["gsc", "ga4", "google analytics", "service account"] },
  { id: "robots", label: "Robots.txt & AI crawlers", category: "editorial", subgroup: "seo", description: "Allow or block AI answer engines and model training, per-crawler exceptions, extra robots.txt rules and a live preview.", keywords: ["robots", "robots.txt", "ai crawlers", "ai bots", "gptbot", "claudebot", "perplexitybot", "google-extended", "training", "user-agent", "disallow", "crawl-delay"], pinned: true },
  { id: "data", label: "Data sources", category: "editorial", subgroup: "seo", description: "Search Console and GA4 properties, PageSpeed, DataForSEO, X topic spikes and sync.", keywords: ["property", "pagespeed", "dataforseo", "sync", "x", "twitter", "trends", "topic spikes"], module: AGENT },
  { id: "scoring", label: "Scoring & rules", category: "editorial", subgroup: "seo", description: "Scores, thresholds and rules of the SEO checks.", keywords: ["weights", "thresholds", "rules"], module: AGENT },
  { id: "content", label: "Content & links", category: "editorial", subgroup: "seo", description: "Content audit, internal linking and URL submission.", keywords: ["internal links", "audit", "url inspection", "indexnow", "submission"], module: AGENT },
  { id: "crawler", label: "Crawler", category: "editorial", subgroup: "seo", description: "The technical-health crawler.", keywords: ["crawl", "technical health", "user agent"], module: AGENT },
  { id: "indexnow", label: "IndexNow", category: "editorial", subgroup: "seo", description: "Tell Bing and other IndexNow engines as soon as a post changes.", keywords: ["bing", "yandex", "indexing", "instant indexing"] },
  { id: "topic-ranking", label: "Topic ranking", category: "editorial", subgroup: "ml", description: "How discovered topics are scored (your weights per factor, or the evaluated topic model), which are selected for the calendar, and the ranked topics with Select and Reject.", keywords: ["ranking", "scoring", "weights", "factors", "search volume", "keyword difficulty", "intent", "trend velocity", "engagement", "relevance", "content gap", "freshness", "competition", "evergreen", "priority", "selection", "minimum score", "planning crew", "topic model"], module: AGENT },
  { id: "ml", label: "ML & retrieval", category: "editorial", subgroup: "ml", description: "Machine-learning models, retrieval and embeddings.", keywords: ["machine learning", "embeddings", "retrieval", "ranking"], module: AGENT },
  { id: "rag", label: "Hybrid RAG", category: "editorial", subgroup: "ml", description: "The shared moks-rag service that indexes published posts.", keywords: ["moks-rag", "rag", "search", "embeddings", "reindex"] },
  { id: "research-checks", label: "Research checks", category: "editorial", subgroup: "articles", description: "How many independent sources an article's research must have read before it is written; otherwise it stops as Research failed.", keywords: ["research", "sources", "independent sources", "fact check", "verification", "confirmed", "unconfirmed", "allegations", "breaking news", "research failed"], module: AGENT },
  { id: "ai", label: "AI & drafts", category: "editorial", subgroup: "articles", description: "AI drafting, models and quality gates for content flows, AI visibility and the crew prompt review.", keywords: ["drafts", "claude", "writer model", "quality", "prompt review", "openai"], module: AGENT },
  { id: "draft-images", label: "Images in drafts", category: "editorial", subgroup: "images", description: "How many article images and infographics each calendar draft gets besides its cover.", keywords: ["article images", "infographics", "illustrations", "images per article", "draft images", "pipeline"], module: AGENT },
  { id: "media-generation", label: "Image & video generation", category: "editorial", subgroup: "images", description: "The LiteLLM models behind “Generate”, what they offer, and the style presets.", keywords: ["images", "video", "cover image", "ai images", "litellm", "presets", "styles", "gemini"] },
  { id: "media-limits", label: "Generation limits", category: "editorial", subgroup: "images", description: "How many images and videos authors and the site may generate, attempts and timeouts.", keywords: ["quota", "rate limit", "images", "video", "concurrency", "retry", "timeout"] },
  { id: "media-ai-label", label: "AI image labels", category: "editorial", subgroup: "images", description: "Whether the site marks images made by an image model as “AI-generated” for readers.", keywords: ["ai-generated", "label", "disclosure", "transparency", "news", "illustration", "generated images"] },
  { id: "media-alt-text", label: "AI alt text", category: "editorial", subgroup: "images", description: "The vision model that suggests alt text for images in the media library, and whether it can read images.", keywords: ["alt text", "alternative text", "accessibility", "vision", "describe image", "screen reader", "media library"] },
  { id: "editorial-publishing", label: "Publishing and scheduling", category: "editorial", subgroup: "publishing", description: "The publishing policy (automatic, approval, drafts only), the emergency pause, publishing limits and times, and the preparation lead.", keywords: ["publishing policy", "auto publish", "automatic publishing", "approval", "pause", "emergency stop", "limits", "per day", "per week", "publishing times", "schedule", "preparation", "news", "editorial calendar"], pinned: true },
  { id: "schedules", label: "Schedules", category: "editorial", subgroup: "publishing", description: "When the SEO jobs run.", keywords: ["cron", "schedule", "daily"], module: AGENT },
  { id: "reports", label: "Reports", category: "editorial", subgroup: "monitoring", description: "The SEO-AI reports and who receives them.", keywords: ["email report", "recipients", "weekly"], module: AGENT },

  { id: "analytics", label: "Analytics & ads", category: "integrations", description: "GA4 measurement, AdSense, consent, ads.txt and Reader Revenue Manager.", keywords: ["ga4", "adsense", "ads", "consent", "ads.txt", "reader revenue manager", "google analytics"], pinned: true },

  { id: "practice", label: "Python practice", category: "practice", description: "Code execution, quotas, the AI tutor, the leaderboard and retention.", keywords: ["executor", "runtimes", "tutor", "quotas", "leaderboard"] },

  { id: "backups", label: "Backups", category: "system", description: "The backup schedule, encryption and storage bucket.", keywords: ["backup", "schedule", "retention", "encryption", "restore"], pinned: true },
  { id: "cloudflare", label: "Cloudflare cache", category: "system", description: "The Cloudflare zone and token, and what is purged when content changes.", keywords: ["cloudflare", "cache", "purge", "cdn", "zone"] },
];

const BY_ID = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]));
const CATEGORY_BY_ID = new Map(SETTINGS_CATEGORIES.map((c) => [c.id, c]));

/** Section ids renamed with D-112 (image and video generation went to LiteLLM): old links open the new section. */
const RENAMED_SECTIONS: Record<string, string> = { gemini: "media-generation", "image-limits": "media-limits", "video-generation": "media-limits" };

export const settingsSection = (id: string): SettingsSectionDef | undefined => BY_ID.get(RENAMED_SECTIONS[id] ?? id);
export const settingsCategory = (id: string): SettingsCategory | undefined => CATEGORY_BY_ID.get(id as SettingsCategoryId);

/**
 * Categories merged into Editorial calendar on 2026-12-04 (D-149): their addresses (bookmarks, e-mails, MCP
 * documentation links, the guide) open Editorial calendar with the same query, and the section then opens.
 */
export const CATEGORY_ALIASES: Readonly<Record<string, SettingsCategoryId>> = { ai: "editorial", agent: "editorial", assistants: "editorial", seo: "editorial", publishing: "editorial" };

/** Where an old category address goes now (keeping its query), or null when it is not an old category. */
export function aliasedCategoryHref(id: string, query: Record<string, string | string[] | undefined>): string | null {
  const to = CATEGORY_ALIASES[id];
  if (!to) return null;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) for (const one of v === undefined ? [] : Array.isArray(v) ? v : [v]) params.append(k, one);
  const q = params.toString();
  return `${settingsCategoryHref(to)}${q ? `?${q}` : ""}`;
}

/** The address of a category: `/admin/settings/access`. */
export const settingsCategoryHref = (id: SettingsCategoryId) => `${SETTINGS_PATH}/${id}`;

/**
 * The address of a section, and optionally of an element in it: `/admin/settings/access?section=social#…`. Throws for
 * an unknown id, so a link to a section that does not exist fails in the tests, not in front of an admin.
 */
export function settingsHref(id: string, anchor?: string): string {
  const s = BY_ID.get(id);
  if (!s) throw new Error(`Unknown settings section ${id}`);
  return `${settingsCategoryHref(s.category)}?section=${encodeURIComponent(id)}${anchor ? `#${anchor}` : ""}`;
}

/** What a person can see: the module's sections only while it is set up. */
export type SettingsVisibility = { seoAgent: boolean };

export const sectionVisible = (s: SettingsSectionDef, v: SettingsVisibility) => !s.module || (s.module === "seo-agent" && v.seoAgent);

/** The sections of a category, in order, that are visible. */
export const sectionsOf = (category: SettingsCategoryId, v: SettingsVisibility) => SETTINGS_SECTIONS.filter((s) => s.category === category && sectionVisible(s, v));

/** The categories with at least one visible section, each with its visible sections. */
export function visibleCategories(v: SettingsVisibility): (SettingsCategory & { sections: SettingsSectionDef[] })[] {
  return SETTINGS_CATEGORIES.map((c) => ({ ...c, sections: sectionsOf(c.id, v) })).filter((c) => c.sections.length > 0);
}

/** The menu's Settings group: the overview, then one entry per visible category. */
export function settingsMenuItems(v: SettingsVisibility): { href: string; label: string; section: string }[] {
  return [
    { href: SETTINGS_PATH, label: "All settings", section: "Settings" },
    ...visibleCategories(v).map((c) => ({ href: settingsCategoryHref(c.id), label: `${c.label} settings`, section: "Settings" })),
  ];
}

// --- Old addresses ------------------------------------------------------------------------------------------------

/**
 * Settings pages before 2026-11-26 → the section that holds their settings now. Keyed by the old path, then by the old
 * `?section=` (or `?tab=`) value; "" is the page opened without one. The old pages redirect with `movedTo`, so
 * bookmarks, the guide's old links and e-mails still open the right form.
 */
export const OLD_ADDRESSES: Record<string, Record<string, string>> = {
  "/admin/integrations": {
    "": "social",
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
    data: "data",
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
  return `${settingsCategoryHref(BY_ID.get(id)!.category)}?${params.toString()}${anchor ? `#${anchor}` : ""}`;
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
