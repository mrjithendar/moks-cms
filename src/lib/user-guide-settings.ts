import "server-only";
import { SCOPES } from "./mcp-oauth/oauth";
import { DEFAULT_SETTINGS as PRACTICE } from "./practice/settings";
import { GROUPS } from "./runtime-settings";
import { FIELD_HELP, leafPaths, MOVED_FIELDS, SECTION_LABELS, SETTINGS_TABS, tabOf, type Json } from "./seo-intel/settings-meta";
import { DEFAULT_SEO_SETTINGS } from "./seo-intel/settings";
import { settingsCategory, settingsCategoryHref, settingsHref, settingsSection } from "./settings-areas";

/**
 * The settings reference in the user guide: every setting and option, what it does and its default. Defaults only,
 * never a stored value, so the same reference can be public.
 *
 * Generated from the code where the code has a registry (Automation & AI from DEFAULT_SEO_SETTINGS and its help
 * text, the runtime settings from runtime-settings GROUPS, MCP scopes from the OAuth server), so it cannot drift; the
 * Appearance, Integrations and Storage forms have no registry and are described here from their labels.
 */

export type SettingRow = { name: string; key?: string; help?: string; default?: string };
export type SettingsGroup = { id: string; area: string; title: string; description?: string; href: string; rows: SettingRow[] };

const humanize = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function fmt(v: Json | undefined): string {
  if (v === undefined || v === null || v === "") return "empty";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "none";
  return String(v);
}

function getPath(obj: Json, path: string): Json | undefined {
  let cur: Json | undefined = obj;
  for (const k of path.split(".")) cur = cur && typeof cur === "object" && !Array.isArray(cur) ? (cur as Record<string, Json>)[k] : undefined;
  return cur;
}

function seoGroups(): SettingsGroup[] {
  const doc = { ...DEFAULT_SEO_SETTINGS, llmKey: undefined } as unknown as Json;
  const sections = Object.keys(DEFAULT_SEO_SETTINGS).filter((k) => k !== "llmKey");
  const tabs = [...SETTINGS_TABS, { id: "other", label: "Other", sections: [], description: "" }];
  return tabs.flatMap((tab) => {
    const mine = sections.filter((s) => tabOf(s) === tab.id);
    if (!mine.length) return [];
    return mine.map((section) => ({
      id: `seo-${section}`,
      area: areaOf(tab.id === "other" ? "data" : tab.id),
      title: `${tab.label}: ${SECTION_LABELS[section] ?? humanize(section)}`,
      description: tab.description,
      href: tab.id === "other" ? settingsCategoryHref("editorial") : settingsHref(tab.id),
      rows: leafPaths(getPath(doc, section) ?? {}, [section]).map((path) => ({
        name: path.split(".").slice(1).map(humanize).join(" › "),
        key: path,
        help: MOVED_FIELDS[path] ? `${FIELD_HELP[path] ?? ""} Shown here read only; changed in ${MOVED_FIELDS[path]!.where}.`.trim() : FIELD_HELP[path],
        default: fmt(getPath(doc, path)),
      })),
    }));
  });
}

/** The guide area of a settings section: "Settings → <its category>" (lib/settings-areas.ts). */
export function areaOf(sectionId: string): string {
  const section = settingsSection(sectionId);
  return `Settings → ${(section && settingsCategory(section.category)?.label) ?? "General"}`;
}

/** Runtime settings, each group under its section of the Settings area (the section id is the group id). */
function runtimeGroups(): SettingsGroup[] {
  return GROUPS.map((g) => ({
    id: `runtime-${g.id}`,
    area: areaOf(g.id),
    title: g.title,
    description: `${g.description} An empty field uses the deployment's environment variable of the same name.`,
    href: settingsHref(g.id),
    rows: g.fields.map((f) => ({
      name: f.label,
      key: f.env,
      help: [f.hint, f.options ? `Options: ${f.options.map((o) => o.label).join(", ")}.` : "", f.type === "secret" ? "Secret: encrypted, never shown again." : ""].filter(Boolean).join(" ") || undefined,
      default: f.type === "boolean" ? "off" : "from the environment",
    })),
  }));
}

const r = (name: string, help?: string, def?: string): SettingRow => ({ name, help, default: def });

/** Appearance (lib/site-config/schema.ts defaultConfig; labels from app/admin/appearance/panels.tsx). */
const APPEARANCE: Omit<SettingsGroup, "area" | "href">[] = [
  {
    id: "appearance-general",
    title: "General",
    description: "Every Appearance change is saved as a private draft, previewed on the real pages and published explicitly; Revision history keeps every version for rollback.",
    rows: [
      r("Site name"),
      r("Publication name", "Used in news sitemaps and structured data."),
      r("Tagline", "Shown on the generated share card."),
      r("Description", "The default meta description and footer text (50–200 characters)."),
      r("Editorial time zone", "Time zone for dates across the site.", "the site's time zone"),
      r("Date format", "29 Oct 2026, Oct 29, 2026, 29 October 2026 or 2026-10-29.", "29 Oct 2026"),
      r("Public contact email", "Shown on the contact page and, if enabled, in the footer."),
      r("Location", "Shown next to the contact email."),
      r("GitHub / LinkedIn / X / YouTube / Mastodon", "Social profile links (https only) used by the header, footer and author pages."),
      r("Comments", "Signed-in readers can comment and reply under posts. Each post can also lock or close its discussion.", "on"),
      r("New reader comments need approval", "Readers' comments appear after a moderator approves them. Authors' and admins' comments never wait.", "on"),
      r("Readers can edit their comments for", "0 means no time limit. Comments can always be deleted by their author.", "1440 min"),
      r("Reader sign-up", "New accounts by email or Google/GitHub. Existing users can always sign in.", "on"),
      r("Contact form", "Shown on /contact; messages arrive in Admin → Messages.", "on"),
      r("Public user manual", "Publishes this guide at /user-manual for everyone (documentation and defaults only, no site data).", "off"),
      r("Enable maintenance mode", "Readers see a maintenance page instead of the site; staff can still sign in.", "off"),
      r("Message for readers", "Shown on the maintenance page (up to 300 characters)."),
      r("Ask crawlers to retry after", "Sent to search engines as Retry-After (5–1440 minutes).", "30 min"),
    ],
  },
  {
    id: "appearance-branding",
    title: "Branding",
    rows: [
      r("Show the site name next to the logo", undefined, "on"),
      r("Logo (light theme)", "From the media library."),
      r("Logo (dark theme, optional)", "Used when the dark theme is on; empty uses the light logo."),
      r("Logo on phones (optional)", "A compact mark for narrow screens."),
      r("Favicon"),
      r("Apple touch icon", "The icon used when someone adds the site to an iPhone home screen."),
      r("Share image", "Default image for links shared on social networks."),
    ],
  },
  {
    id: "appearance-header",
    title: "Header",
    rows: [
      r("Preset", "4 starting layouts.", "standard"),
      r("Width", "Page width or full width.", "page width"),
      r("Height", "Compact, regular or tall.", "regular"),
      r("Navigation position", "After logo, centred or right."),
      r("Logo size", "Small, medium or large."),
      r("Keep the header visible while scrolling", undefined, "on"),
      r("Background", "Page, tinted, accent or an image (with mobile crop and overlay)."),
      r("Search", "Show the search button."),
      r("Light/dark switch", "Also controls the theme selector in the footer and mobile menu."),
      r("Account avatar and menu", "When hidden, readers can still sign in at /login; consider a menu link to it."),
      r("Social profile icons", "On wide screens only; profiles come from General."),
      r("Call-to-action button", "A highlighted button in the header."),
      r("Button text", "Up to 24 characters."),
      r("Button link", "A site path like /hire-me or an https link."),
      r("Show the announcement", "A bar above the header."),
      r("Text", "The announcement text (up to 200 characters)."),
      r("Link (optional)", "Where the announcement leads."),
      r("Style", "Neutral, accent or warning."),
      r("Readers can dismiss it", "Remembered in their browser until the text changes."),
    ],
  },
  {
    id: "appearance-navigation",
    title: "Navigation",
    rows: [
      r("Menus", "Up to 8 menus, chosen from the Menu to edit select; choose which one is the header menu (1–8 top-level items)."),
      r("Menu items", "Link to pages, topics, sections, authors or https URLs; one level of sub-items; reorder with arrow buttons or drag-and-drop; indent/outdent; open in a new tab."),
      r("Previews", "Desktop and phone previews of the header menu."),
    ],
  },
  {
    id: "appearance-footer",
    title: "Footer",
    rows: [
      r("Preset", "Columns, simple or centred."),
      r("Alignment", "Left or centre."),
      r("Spacing", "Compact, regular or spacious."),
      r("Background", "Tinted, page, inverted or an image."),
      r("Heading / Links from / Menu", "Up to 4 columns, each with a heading and links from a menu or the topic list."),
      r("Logo and site name"),
      r("Description", "Empty uses the site description from General."),
      r("Social profile links"),
      r("RSS feed link"),
      r("Contact email and location", "From General → Contact."),
      r("Sitemap link", "A Sitemap link next to the policy links, to the readers' sitemap at /sitemap: every page, topic and article, grouped by section and topic, from the same list as sitemap.xml. The page is there either way; while linked it is also listed in sitemap.xml.", "off"),
      r("Copyright line", "{year} becomes the current year and {site} the site name. Policy links and Privacy choices are always present."),
    ],
  },
  {
    id: "appearance-theme",
    title: "Typography & colours",
    rows: [
      r("Preset", "Default, Editorial, Midnight or High contrast."),
      r("Body font / Heading font", "Inter, IBM Plex Sans, Source Sans 3, Source Serif 4, or System font: the reader's own font, which downloads nothing and is the lightest choice."),
      r("Code font", "JetBrains Mono, IBM Plex Mono, or System monospace: the reader's own font, which downloads nothing."),
      r("Heading weight", "Semibold, bold or extra bold."),
      r("Text size", "Default, larger or largest. Scales all text; form inputs never go below 16 px."),
      r("Article line height", "1.5–1.9."),
      r("Light and dark palettes", "Page, cards, text, secondary, meta, borders, accent and links, with live contrast ratios."),
      r("Page width", "64–88 rem."),
      r("Article reading width", "36–50 rem; about 70 characters per line at 43 rem."),
      r("Spacing between sections", "Compact, comfortable or spacious."),
      r("Corner radius", "None, small, medium or large."),
      r("Buttons and inputs", "Rounded, pill or square."),
      r("Default theme for new visitors", "Follow device, light or dark. Readers can still switch if the switch is shown.", "follow device"),
    ],
  },
  {
    id: "appearance-homepage",
    title: "Homepage",
    rows: [
      r("Sections", "Introduction, latest articles, hand-picked articles, topics, projects, editorial standards, author bio, call to action and a plain-text block: add, remove, reorder, hide or duplicate."),
      r("Section content", "Headings, text, links, images, layout, spacing and background; searchable pickers for articles and topics."),
      r("Author", "Which author the author-bio section shows."),
    ],
  },
  {
    id: "appearance-blog",
    title: "Blog & articles",
    rows: [
      r("Layout", "Grid or list."),
      r("Cards per row (wide screens)", "2 or 3."),
      r("Articles per page", "6–24."),
      r("Excerpt lines (0 hides it)", "0–4."),
      r("Cover image shape", "16:9, 3:2, 4:3, square or no cover."),
      r("Topic / Article type (News, Tutorial…) / Date / Reading time", "What each listing card shows."),
      r("Pinned posts at the top (at most)", "How many pinned posts go first on the homepage lists and on section and topic pages, most recently pinned first. Empty = no limit (every pinned post); pinned posts past the number are listed by date; 0 lists everything by date.", "empty (no limit)"),
      r("“Pinned” label on cards", "A Pinned label on the cards of the pinned posts listed first.", "off"),
      r("Reading width", "Narrow, default or wide."),
      r("Body text size (desktop)", "16–19 px."),
      r("Breadcrumbs / Author in the byline / “Updated” date", "What an article page shows."),
      r("Author card after the article"),
      r("Show a table of contents"),
      r("Only for articles with at least", "2–8 headings."),
      r("On wide screens", "Table of contents in the right margin or above the article."),
      r("Related reading", "Related articles under each post."),
      r("How many", "1–6 related articles."),
      r("Share links", "Plain links to each network's share page: no third-party scripts."),
    ],
  },
  {
    id: "appearance-media",
    title: "Media",
    rows: [
      r("Image corners", "Square, small or medium."),
      r("Captions", "Centred or left."),
      r("Gallery columns", "2, 3 or 4."),
      r("Cloudflare R2 storage", "Status: uploads need storage configured (Settings → Integrations → Cloudflare R2 / Amazon S3)."),
    ],
  },
  {
    id: "appearance-seo",
    title: "SEO & integrations",
    rows: [
      r("Homepage title", "Up to 70 characters."),
      r("Title separator", "|, ·, — or -."),
      r("Search result preview", "How an article's title may look in Google, through the Articles template when one is set."),
      r("Title and description templates", "Optional, for Articles, News, Projects, Pages, Topic pages, Tag pages, Author pages and the Search page, each with a search-result preview (and page 2 for listings). Empty: the page's title with the separator and site name, and its own description, as without templates. A post's or page's own SEO title and meta description always win.", "empty"),
      r("Title template", "Variables {title}, {site}, {sep}, {year}, plus {category} and {author} for articles, {category} and {page} for topic pages, {page} for tag pages, {author} and {page} for author pages. Must include {title} (or {category} / {author} on their listings). Empty parts are left out with their separator; {site} is left out past 60 characters; page 2 onwards always differs. Up to 120 characters.", "empty"),
      r("Meta description template", "The same variables, plus {description} (the page's own description). An unknown variable blocks publishing. Up to 300 characters.", "empty"),
      r("Google Search Console verification", "Status; tokens are set in Integrations."),
      r("Bing Webmaster Tools verification", "Status; tokens are set in Integrations."),
      r("Google Analytics 4", "Status; loads in production only, with Consent Mode."),
      r("Google AdSense", "Status and number of ad slots."),
      r("ads.txt", "Whether /ads.txt is served."),
      r("Consent default", "Denied everywhere until consent, or only in the EEA, UK and Switzerland."),
      r("IndexNow", "Status; turned on in Integrations."),
      r("Cloudflare Turnstile", "Status; without it email sign-in and forms are unavailable."),
      r("Email", "Status; without it password resets are not sent."),
      r("Social sign-in", "Which providers are enabled."),
      r("Image generation (LiteLLM)", "Status; set up in Editorial → Editorial Settings → Images → Image & video generation."),
    ],
  },
  {
    id: "appearance-hire-me",
    title: "Hire me",
    rows: [
      r("Show the Hire me page", "Off: /hire-me is not found and every call to action is hidden. Add the page to a menu in Navigation."),
      r("Availability", "Available, limited, or not taking new work (keeps the page but hides booking buttons and the article call to action)."),
      r("Availability note", "A short line under the availability."),
      r("Headline"),
      r("Introduction"),
      r("Reply time (shown under the form)"),
      r("Currency"),
      r("Intro call booking link", "Your Cal.com (or other https) booking page. Used by “Book an intro call” and by offers without their own link."),
      r("Open Cal.com links in a pop-up on the page", "Cal.com's scheduler loads only when a visitor clicks Book."),
      r("Self-hosted Cal.com address (optional)", "Only if you run Cal.com yourself. Bookings reach Admin → Bookings through a webhook (Bookings → Cal.com bookings)."),
      r("Offer paid calls", "Shown only while the page is on, you are taking work, both rates are set and the Razorpay keys are saved."),
      r("Title / Summary", "For the paid call and each offer."),
      r("Price per minute in India (INR)", "e.g. 50 → a 30-minute call costs ₹1,500."),
      r("Price per minute elsewhere (USD)", "e.g. 1.5 → a 30-minute call costs $45."),
      r("Shortest call / Longest call", "5–480 minutes."),
      r("Lengths offered in steps of", "5–120 minutes."),
      r("Booking link after payment (optional)", "Empty: the intro call link."),
      r("Offer this", "Show an offer (consulting, freelance, speaking, mentoring)."),
      r("Price from (0 = on request) / Per", "The offer's starting price and unit."),
      r("Booking link for this offer (optional)"),
      r("Show it", "The call to action under articles, with its Text."),
      r(
        "Hire me box: show on these categories",
        "Category slugs, separated by commas (as in /category/<slug>), whose articles show the box. Empty: no article shows it.",
        "aws-cloud, kubernetes, devops-sre, ai-engineering, ai-agents",
      ),
    ],
  },
  {
    id: "appearance-advanced",
    title: "Advanced (custom CSS)",
    rows: [r("Apply custom CSS", "Restricted CSS applied to the public site.", "off"), r("CSS", "Validated, up to 10,000 characters.")],
  },
];

const INTEGRATIONS: SettingsGroup[] = [
  {
    id: "integrations-social",
    area: areaOf("social"),
    title: "Social sign-in (Google, GitHub)",
    href: settingsHref("social"),
    rows: [
      r("Allow sign-in with Google / GitHub", "Show this provider on the sign-in page."),
      r("Authorized redirect / callback URL", "Read-only: register exactly this URL with the provider."),
      r("Client ID / Client secret", "From the provider's developer console. The secret is stored encrypted; leave it empty to keep it."),
      r("Use environment instead", "Drops the saved values and falls back to the deployment's environment variables."),
    ],
  },
  {
    id: "integrations-indexnow",
    area: areaOf("indexnow"),
    title: "IndexNow",
    href: settingsHref("indexnow"),
    rows: [
      r("Turn on IndexNow / Turn off", "Submits new and changed URLs to IndexNow search engines (Bing and others) in production.", "off"),
      r("Key file / New key", "Served by the site so search engines can confirm the key belongs to it; New key replaces it."),
      r("Submit all pages now", "Sends every public URL once, for example after turning it on."),
      r("Pause submissions / Resume submissions", "Indexing protection: stops every IndexNow and Bing Webmaster send at once; queued requests wait until Resume.", "not paused"),
      r("Require approval for automatic submissions / Send automatic submissions without approval", "Routes the submissions publishing sends by itself into the approval queue instead of sending them at once.", "off (sent without approval, as before)"),
      r("URLs to submit / Request submission", "Queues eligible published pages of this site for approval; drafts, private, noindex, redirected, deleted and duplicate addresses are refused with their reason."),
      r("Approve / Cancel", "Sends a queued request to the providers, or drops it with a reason. A receipt never marks a page indexed."),
    ],
  },
  {
    id: "seo-robots",
    area: areaOf("robots"),
    title: "Robots.txt & AI crawlers",
    description:
      "Over the site's default (aiCrawlers in site.json, both allow). Saved together with Save, applied at once on every server; Cloudflare's copy of /robots.txt is purged when purging is on. Outside production robots.txt stays open to every crawler, whatever is set here.",
    href: settingsHref("robots"),
    rows: [
      r("Answer engines (AI search and citations)", "Allow or block OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot and Perplexity-User. Blocking them takes the site out of AI answers.", "site default (site.json)"),
      r("Model training", "Allow or block GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot and meta-externalagent. Blocking them does not affect search or AI answers.", "site default (site.json)"),
      r("Per-crawler exceptions", "Allow or block one AI crawler whatever its group says.", "as its group"),
      r(
        "Extra robots.txt rules",
        "User-agent, Allow, Disallow and Crawl-delay lines, # comments and blank lines, checked line by line (an error names its line). Rules for User-agent: * apply to every crawler, also to one with its own group. Rules that keep every crawler or a search engine (Googlebot, Bingbot, Applebot, DuckDuckBot, YandexBot) from the whole site or a sitemap need the confirmation box when they are first saved.",
        "empty",
      ),
      r("Preview", "Exactly what /robots.txt serves in production once saved, updated as you type."),
    ],
  },
  {
    id: "editorial-publishing",
    area: areaOf("editorial-publishing"),
    title: "Editorial calendar: publishing and scheduling",
    description: "What the editorial automation may do once a calendar item's draft and cover pass every check (D-148), and what a calendar post needs before it is published (D-181). Every number starts empty, and empty means no limit.",
    href: settingsHref("editorial-publishing"),
    rows: [
      r("Publishing policy", "Fully automated publishing (a validated draft with its cover is scheduled in the next free slot and published then), Generate and schedule but require editorial approval (a slot is proposed; a person presses Schedule), or Generate drafts only. Not chosen: nothing is scheduled or published automatically.", "not chosen"),
      r("Require a person's approval to publish", "A calendar post is published only after an admin, signed in as themselves, approved it exactly as it is (Approve for publication in Pipeline → Publication, Schedule, Publish, or Approve & publish in the review queue). Any later change readers see needs a new approval; the automation, flows and API keys can never approve. Off: the other six requirements still apply (D-181).", "on"),
      r("Pause all automatic publishing", "The emergency stop, also on the calendar. Nothing is scheduled automatically and posts the automation scheduled are not published when due; they go out after Resume, once checked again. Posts a person scheduled are not affected.", "off"),
      r("Reason", "Shown on the calendar while paused.", "empty"),
      r("Articles per day", "At most this many publications on one day in the site's time zone (scheduled and published, people's included). People's own Schedule is never refused.", "empty (no limit)"),
      r("Articles per week", "At most this many publications from Monday to Sunday.", "empty (no limit)"),
      r("Minutes between articles", "At least this long between two publications.", "empty (no limit)"),
      r("Publishing times", "Times of day (24-hour, the site's time zone) the automation publishes at, e.g. 08:30, 17:00. Empty: any time.", "empty (any time)"),
      r("Start writing this many hours before publication", "A dated item's draft starts this long before its publication time. Empty: as soon as it has a date. Time-sensitive news is always written at once.", "empty"),
    ],
  },
  {
    id: "stuck-alerts",
    area: areaOf("stuck-alerts"),
    title: "Editorial calendar: stuck items",
    description: "D-192. Calendar items that sit too long in a failed or a waiting step are listed with the reason and a link in a banner on the Editorial calendar and its Pipeline, and counted in the automation overview. Off until you set a number.",
    href: settingsHref("stuck-alerts"),
    rows: [
      r("Stuck after (hours)", "An item counts as stuck after this long in a failed step (research, writing, images, validation, publishing) or a waiting step (researching and writing, images, checks, waiting for review or for the publishing policy, a pending publish request, a scheduled post past its time). 1–720.", "empty (off)"),
      r("Also email the editorial alert recipients", "Once for each item that becomes stuck, one message listing the new ones, to the draft digest and report recipients (Settings → Email & notifications), through the email provider. Needs a number above.", "off"),
    ],
  },
  {
    id: "topic-discovery",
    area: areaOf("topic-discovery"),
    title: "Editorial calendar: topic discovery",
    description: "What the flow Find content topics reads (D-150, D-178). It runs on its schedule and asks each source only when it is due; it stores only new topics with their sources, times and measurements, then validates them in the same run (KAN-239, D-443; invalid ones go to Calendar → Invalid topics), and never ranks, schedules or writes. Filter and sample-size numbers start empty; rate limits start with sensible defaults while DataForSEO stays empty.",
    href: settingsHref("topic-discovery"),
    rows: [
      r("Discover topics", "The switch: the flow does nothing while it is off. Its built-in schedule (AI & automation → Schedules, find-content-topics) runs it every hour; Run now asks every source that is on, whatever its interval.", "off"),
      r("Trends for places", "Yahoo WOEIDs (1 = worldwide). Each place is one X request per run, when trends are open to the account.", "none"),
      r("Searches", '"Label | X search query", one per line: post counts (how fast the topic grows) and recent posts (engagement), when those endpoints are open to the account.', "none"),
      r("Also search the X topic spikes topics", "Adds the topics from Editorial Settings → X topic spikes to the searches.", "on"),
      r("Posts read per search", "Empty: X's minimum (10).", "empty"),
      r("Minimum engagement per post, Minimum author followers, Minimum author account age", "Spam filters that need a number; each applies only when set. Sensitive, promotional, near-empty, hashtag-stuffed and copied posts are always dropped.", "empty (not applied)"),
      r("Content sources", "Fetch the content sources in the same run and turn their stories into topics.", "on"),
      r("Stories from the last hours", "Empty: since the content sources were last read successfully.", "empty"),
      r("Search Console gaps, Content ideas", "Also use queries with demand no article answers, and Promotion's content ideas.", "on"),
      r("Seed keywords", "DataForSEO keyword ideas: one seed per line. DataForSEO Labs (Live) suggests related keywords with their search volume and difficulty; ideas with search volume become topics and their metrics are kept. Within the monthly DataForSEO budget (Settings → Integrations → DataForSEO). Empty: DataForSEO is not asked.", "none"),
      r("Ideas per request", "How many keyword ideas DataForSEO returns per request. Empty: DataForSEO's own default (up to 700).", "empty"),
      r("Rate limits (minutes)", "Per source (X, DataForSEO, Content sources, Search Console gaps, Content ideas): the minimum minutes between two scheduled requests to it. Empty: skipped on scheduled runs (still runnable via Run now, except DataForSEO, which requires both seed keywords and an interval). A source that fails is asked again after 1 minute, then 2, 4 … up to 6 hours; the other sources carry on. A change to the DataForSEO seed keywords makes it eligible for the next scheduled run, subject to its budget and retry backoff. Run details explain why each source was skipped and when it is next due, when known. Each source's last request, outcome and next due time show below the fields.", "news 60, ideas 60, X 360, GSC 1440, DataForSEO empty"),
      r("Check X access", "Asks X which discovery endpoints this account may call (four requests, counted against the monthly cap) and shows each answer: open, rate-limited, not in this access, needs a user sign-in, no credits, token refused."),
    ],
  },
  {
    id: "topic-ranking",
    area: areaOf("topic-ranking"),
    title: "Editorial calendar: topic ranking",
    description: "How the flow Schedule topics ranks valid topics and gives the best calendar dates (D-178). The weights are fixed (not a setting); you set which categories may be scheduled, their priority and a lower cap.",
    href: settingsHref("topic-ranking"),
    rows: [
      r("How topics are ranked", "Fixed weights: SEO opportunity 25 %, trending potential 20 %, audience relevance 20 %, freshness 15 %, search intent 10 %, editorial priority 10 %. Measurements are scaled against the batch; freshness halves every 24 hours for news and every 14 days for evergreen topics; a topic that repeats a calendar entry, a recent article or a better-ranked topic scores less. A factor without data counts as 0 and is named in the topic's explanation."),
      r("Opportunity score", "D-343. Validation scores every topic on seven factors and shows the breakdown in its details: Search demand 20 %, Topical relevance 20 %, Content gap 20 %, Ranking opportunity 15 %, Trending signals 10 %, Business value 10 %, Original evidence potential 5 % (whole percentages that add up to 100; Use the defaults puts these back). Each factor is measured (search volume, Search Console, discovery signals, your category priority) or judged by the Editorial Strategist, and says which. A factor without data is left out and its weight not counted, so a topic without search history is never scored as 0; the score says how much of the weight had data. Changing a weight re-scores every topic at once. Schedule topics still ranks with the fixed weights above.", "20/20/20/15/10/10/5"),
      r("Categories", "Allowed categories (none: any) and a priority per category (0–100): the editorial priority factor, and the opportunity score's business value.", "any; no priorities"),
      r("At most per run", "Cap on topics scheduled per run; never more than five.", "empty (five)"),
      r("At most open drafts", "KAN-166 (D-387). Capacity: topics waiting to be written, being researched or written, drafted with images or checks under way, or waiting for review. When this many are open, Schedule topics schedules nothing and the run says why; otherwise it schedules at most the difference.", "empty (no limit)"),
      r("At most drafting runs at once", "Capacity: research, writing and image runs queued or running. When this many run, Schedule topics waits.", "empty (no limit)"),
      r("Budget reserve (%)", "Capacity: the share of the LiteLLM budget kept back (read from the spend check every 15 minutes, never changed here). At or below the reserve nothing is scheduled; above it, a run schedules only as many topics as the rest pays for at the average cost per article of the last 30 days (with at least three articles; otherwise the budget only stops scheduling at the reserve). A run's cap is the lowest of At most per run and these limits, and of the free publication slots in the next 14 days; the run summary and the Calendar's week planner say which limit applied.", "10"),
      r("All valid topics", "D-189. No per-run cap: every valid topic in an allowed category is scheduled, best first. Publishing and scheduling still apply (publishing times, per day, per week, minimum gap, preparation lead), so it means all that fit a slot in the next 90 days; the rest stay valid for a later run. Each scheduled topic is researched and drafted straight away (or at its preparation time).", "off"),
      r("Look up search volume and difficulty for topics", "Adds open topics' keywords to DataForSEO's keyword job; its budget and per-run limit apply.", "off"),
      r("Spread categories", "A publication slot avoids a day that already has a topic of the same category, when another day fits.", "off"),
      r("Schedule, Reject", "Per valid topic in the list: Schedule ranks it and gives it a calendar date now; Reject keeps it out, with your reason (D-343: kept on the topic and in the audit log)."),
    ],
  },
  {
    id: "topic-validation",
    area: areaOf("topic-validation"),
    title: "Editorial calendar: topic validation",
    description: "Rules on top of the Editorial Strategist's verdicts (D-161, D-178). The strategist validates every new topic; these rules are off by default and every minimum starts empty (not checked).",
    href: settingsHref("topic-validation"),
    rows: [
      r("Also apply the Search Console and demand rules", "A topic the strategist finds valid is checked once more. One of your articles already ranks in the top 20 for its query (Search Console, last 28 days): the topic becomes a suggestion on that article in Content audit instead of a calendar entry. Two or more of your articles rank for it: a suggestion in Technical SEO. A topic below your demand minimum is invalid. Time-sensitive news is not held to these. The strategist sees the Search Console facts either way.", "off"),
      r("Minimum Search Console impressions (28 days)", "Your site's impressions for the topic's queries. A topic passes when it meets either minimum you set.", "empty (not checked)"),
      r("Minimum monthly search volume", "From the keyword lookups (Topic ranking → Look up search volume).", "empty (not checked)"),
      r("When a topic has no demand data", "Only when a minimum is set: let it through, or reject it.", "let it through"),
      r("Add anyway, Reject", "Editorial → Calendar, in the row details. Add anyway (an invalid, held, failed, rejected or routed topic) counts it as valid and schedules it; Reject keeps a topic out. Both need your reason (at least five characters): it is kept on the topic with what validation had decided, and in the audit log (D-343)."),
      r("Outcomes and checks", "D-343. Every validated topic has one of seven outcomes: New, Valid, Invalid, Held for review, Failed, Merged with existing topic (it repeats an older valid topic, whose sources it joins) and Existing article refresh recommended (routed to Content audit or Technical SEO). Its details show the topic record (original and improved title, primary and secondary keywords, category, search intent, audience, angle, content type) and twelve checks: website niche, target audience, search intent, existing articles, duplicate topics, keyword cannibalization, search demand, content freshness, technical relevance, originality potential, trustworthy sources and practical value. A check without data says so. A valid topic with too few trustworthy sources is held for review. An emerging topic (first seen in the last 30 days by X or news) is never rejected only because it has no demand data yet."),
    ],
  },
  {
    id: "research-checks",
    area: areaOf("research-checks"),
    title: "Editorial calendar: research checks",
    description: "The research gate (D-152): an article is written only when its research brief rests on enough independent sources.",
    href: settingsHref("research-checks"),
    rows: [
      r("Independent sources for an article", "Distinct sites the research read before writing. Empty: no minimum; the reviewer still flags unsourced claims.", "empty (no minimum)"),
      r("Independent sources for time-sensitive news", "Also counts the outlets that reported the story. Empty: the article minimum, and at least one source: news is never written from nothing.", "empty"),
      r("Researcher output limit (tokens)", "D-189. The most the Editorial Researcher may write for one research brief. It is told the limit and asked for a brief that fits; a brief cut off at the limit fails the research (researcher truncated) and nothing is written, so raise it when that happens. A higher limit can cost more per brief. 256–64,000.", "8,192"),
      r("Let the researcher search Google for sources", "D-191. During research the Editorial Researcher searches Google through DataForSEO (each search counts against the DataForSEO monthly budget) and may read any page in its results. It confirms a vendor's official site with Google (the first result for the vendor's name that is not Wikipedia, social media, code hosting or a Q&A site). Only official sources found this way count towards the minimums: the documentation sites and confirmed vendor sites. Needs DataForSEO on with its credentials.", "Off"),
      r("Web searches per research", "D-191. The most Google searches one research may make (1–100). Empty: no limit beyond the DataForSEO monthly budget.", "Empty"),
      r("Lowest source credibility score", "D-379 (KAN-172). Each source the research cites gets a score from 0 to 100: its kind (official documentation and release notes 30 points, a general web page 3), whether its site is about the product (10), whether it documents the version the claim names (10), how recent it is (10, or 5 when its date is unknown), whether the researcher read it (30) and whether other sites agree (10). In an AI draft, a claim backed only by sources below this score is unsupported and blocks approval until a better source is cited or a person accepts it. 0 turns the minimum off. Briefs researched before scoring existed are not held to it.", "60"),
    ],
  },
  {
    id: "draft-images",
    area: areaOf("draft-images"),
    title: "Editorial calendar: images in drafts",
    description: "Images the editorial pipeline adds to a calendar draft besides its cover (D-153). Both start empty: none.",
    href: settingsHref("draft-images"),
    rows: [
      r("Article images per draft", "The most a draft gets. The writer's image requirements are made first, each in the section it names; any left go to the longest sections without an image. Each is generated from its section's own text (3:2).", "empty (none)"),
      r("Infographics per draft", "The most a draft gets. A diagram the writer asked for goes in its section first; any left go to the sections richest in figures, dates and system parts. Drafted by the Visual crew, drawn by the site with the article's own words and numbers.", "empty (none)"),
      r("Site visual style", "A sentence or two every generated cover and article image follows, for example flat illustrations, muted blues and greys, no text in images. At most 300 characters. Diagrams are drawn by the site and do not use it.", "empty (none)"),
    ],
  },
  {
    id: "quality-review",
    area: areaOf("quality-review"),
    title: "Editorial calendar: quality review",
    description: "The quality gate before human review (D-180): the rules, the Visual Auditor and the Editorial Quality Reviewer check each draft; a person approves it.",
    href: settingsHref("quality-review"),
    rows: [
      r("Check every calendar draft and wait for a person's approval", "On: once its images are in, a draft is checked and waits as Ready for review (every mandatory check passed) or stops as Validation failed. A check that could not be made counts as failed. Off: drafts are validated as before (D-148).", "off"),
      r("Minimum image width and height (px)", "Every image the article shows must be at least this large. Empty: not checked.", "empty (not checked)"),
      r("Largest image file (KB)", "Every image file must be at most this large. Empty: not checked.", "empty (not checked)"),
      r("Duplicate content: text similarity (%)", "At or above it, the duplicate-content check fails. Empty: the closest live post is reported, never failed.", "empty (reported only)"),
      r("Minimum originality score", "KAN-171: under it, the originality score (0–100: overlap with research sources and the site's posts, boilerplate, repeated paragraphs, and Lab output, author's experience or own diagrams) is a warning. Empty: the score is reported only.", "60"),
      r("Copying: article found in one source (%)", "Above it, the source-copying check fails: that much of the article's wording (quotes and code left out) is found in a single research source. Blocks approval even with the quality gate off.", "15"),
      r("Copying: paragraph found in one source (%)", "At or above it, a paragraph of 20 words or more is a copy of that source and the source-copying check fails.", "60"),
    ],
  },
  {
    id: "integrations-rag",
    area: areaOf("rag"),
    title: "Hybrid RAG sync",
    href: settingsHref("rag"),
    rows: [
      r("Reindex all posts", "The backfill: published posts are indexed in the collection and all others removed. With the SEO agent it starts the Hybrid RAG reindex flow and opens its run page, which shows each post as it is sent (chunks, unchanged or not, how long it took) and each removal; without it, every post is queued for the background sync."),
      r("Search published posts by meaning", "Test search: hybrid (meaning and keywords) search over published posts in the collection. No AI answer is generated."),
    ],
  },
  {
    id: "media-generation",
    area: areaOf("media-generation"),
    title: "Image and video generation (LiteLLM)",
    href: settingsHref("media-generation"),
    rows: [
      r("Images and Video", "What LiteLLM offers this site: the alias asked for (moks-cms-image, moks-cms-video), the model behind it and the controls it takes. Models and keys are added in LiteLLM's Admin UI, never here."),
      r("Style presets", "The looks offered in the editor and under Media → Generate: name, style and medium, lighting, composition, colours, details and what to leave out. Edit a built-in one, switch one off, or add your own."),
    ],
  },
  {
    id: "storage-r2",
    area: areaOf("media-storage"),
    title: "Media storage (Cloudflare R2 or Amazon S3)",
    href: settingsHref("media-storage"),
    rows: [
      r("Storage provider", "Cloudflare R2 (no egress fees) or Amazon S3 (any AWS region). Settings saved before 2026-11-18 are R2."),
      r("Account ID", "R2 only: Cloudflare dashboard → R2 → Account details (32 characters)."),
      r("Region", "S3 only: the bucket's AWS region, such as us-east-1 or ap-south-1."),
      r("Bucket / Access key ID / Secret access key", "R2: an API token scoped to this bucket (Object Read & Write). S3: an IAM user's key limited to this bucket. Leave the secret empty to keep it."),
      r("Public media URL (optional)", "A custom domain (R2) or a CloudFront distribution (S3) in front of the bucket; empty serves everything through the site."),
      r("API endpoint override (optional)", "Only for an R2 EU/FedRAMP jurisdiction bucket, or an S3-compatible service such as MinIO."),
    ],
  },
  {
    id: "email-recipients",
    area: areaOf("email-sender"),
    title: "Sender & notifications: who receives the editorial emails",
    description: "The one place the recipient lists are changed; Editorial Settings only turns each email on or off. Up to 10 addresses each.",
    href: settingsHref("email-sender", "notification-recipients"),
    rows: [
      r("Report recipients", "The weekly and monthly briefings go to them, and they are offered when a report is emailed (on or off in Editorial Notifications → Reports).", "none"),
      r("Draft digest recipients", "The weekly digest of drafts waiting for review (on or off in Content Writing → AI & drafts).", "none"),
      r("Alerts", "Stuck items and failed checks after publishing go to both lists, and so do the backup, spend, agent and schedule alerts. When the deployment sets ALERTMANAGER_WEBHOOK_TOKEN, each Prometheus alert notification that Alertmanager delivers to the site goes to both lists too (one email per notification)."),
    ],
  },
  {
    id: "storage-email",
    area: areaOf("email"),
    title: "Email",
    href: settingsHref("email"),
    rows: [
      r("Email provider", "SMTP, Mailgun or Amazon SES. Only the selected provider sends; the others' settings are kept; no automatic failover."),
      r("Sender name / Sender email / Reply-to address"),
      r("SMTP: Host / Port / Encryption / Username / Password", "587 with STARTTLS or 465 with TLS from the start."),
      r("Mailgun: Sending domain / API region / API key", "The verified domain (e.g. mg.example.com), US or EU region, and a sending key for that domain."),
      r("Amazon SES: AWS region / Authentication", "Where the identity is verified; the server's AWS credentials (role / environment) or access keys stored here (limited to ses:SendEmail)."),
      r("Access key ID / Secret access key / Session token", "Only with stored access keys; the session token only for temporary credentials."),
      r("Send the test to", "Sends a test message with the saved settings to this address."),
      r(
        "Send test alert",
        "Under Test message. Sends one test alert through the same path as Prometheus alerts from Alertmanager, to the alert recipients (Sender & notifications), and says what is missing if nothing went out: the webhook token not set in the deployment, no recipients, no email provider, or the provider refusing. At most 3 every 10 minutes; each attempt is in the audit log. It checks the site's half only: whether Alertmanager in the cluster reaches the site is checked with amtool (docs/OBSERVABILITY.md).",
      ),
    ],
  },
];

function mcpGroup(): SettingsGroup {
  return {
    id: "mcp-scopes",
    area: areaOf("mcp"),
    title: "MCP: servers and scopes",
    description: "No scope can approve, publish, roll back or submit to search engines.",
    href: settingsHref("mcp"),
    rows: [
      r("Admin server", "OAuth 2.1 with PKCE; switch ADMIN_MCP_ENABLED.", "off"),
      r("Public server", "Read-only, published articles only, no sign-in; switch PUBLIC_MCP_ENABLED.", "off"),
      ...Object.entries(SCOPES).map(([scope, help]) => ({ name: `Scope ${scope}`, key: scope, help })),
      r("Connected clients", "Each client with its scopes, who allowed it, when it was last used and its status; Revoke ends its access at once."),
    ],
  };
}

/** Editorial → Editorial Settings → Promotion → Distribution (KAN-224, D-429; lib/distribution/config.ts, labels from DistributionActions.tsx). */
const DISTRIBUTION: SettingsGroup = {
  id: "promotion-distribution",
  area: areaOf("promotion"),
  title: "Promotion: distribution",
  description: "Sends a published article to a channel only after an admin approved that exact post (D-429). External channels need credentials in the environment and DISTRIBUTION_LIVE_ADAPTERS=true (requires manual configuration); none is set by default.",
  href: settingsHref("promotion"),
  rows: [
    r("Pause dispatch / Resume dispatch", "Stops every send; approved deliveries wait and go out after Resume. DISTRIBUTION_PAUSED=true on the deployment pauses whatever this says.", "not paused"),
    r("Rollback reason / Pause and cancel unsent", "Pauses, cancels every delivery not yet sent, keeps receipts and marks what went out for follow-up. Nothing is deleted at a provider or reposted.", "empty"),
    r("Published article, Channel, Audience, Send at / Prepare preview", "A preview from the article as published, with campaign tags, channel-safe image and alternative text. GitHub audience: issue:<number>. Send at empty: when approved.", "empty"),
    r("Title, Text, Image alternative text / Save", "Edits the preview; a saved change needs a new approval.", undefined),
    r("Approve this exact post", "Approves this text, link, image, audience, account and time; refused if anything changed since you opened it.", undefined),
    r("Ask the provider / It was sent / It was not sent", "Settle a send whose outcome is unknown before any retry.", undefined),
    r("Resume <channel>", "Sends the channel's parked deliveries again after its credential is renewed.", undefined),
    r("Suppress newsletter recipients / Suppress", "Addresses or Mailchimp member hashes, one per line; only the hash is kept.", "none"),
    r("Hourly limit per channel", "DISTRIBUTION_RATE_LINKEDIN, _X, _NEWSLETTER, _RSS, _GITHUB (sends in a rolling hour).", "5, 10, 1, 60, 10"),
    r("Attempts and timeout", "DISTRIBUTION_MAX_ATTEMPTS (a throttled send is retried until this, then failed); DISTRIBUTION_TIMEOUT_MS (a slower answer counts as unknown).", "5 / 20000"),
  ],
};

/** Settings → Billing & payments → Invoices (lib/invoices.ts DEFAULT_INVOICE_SETTINGS; labels from app/admin/settings/sections/invoices.tsx). */
const INVOICES: SettingsGroup = {
  id: "invoices",
  area: areaOf("invoices"),
  title: "Invoice settings",
  description: "Who invoices are from and what a new invoice starts with. An invoice that was already sent keeps the details it was sent with.",
  href: settingsHref("invoices"),
  rows: [
    r("Business name", "Printed at the top of every invoice. Needed before an invoice can be sent.", "empty"),
    r("Business email", "Shown on the invoice and in the email as the address for questions.", "empty"),
    r("Business address", "One line per row, as it should appear on the invoice.", "empty"),
    r("Tax ID label / Tax ID", "Your registration (GSTIN, GST Reg. No., VAT, UEN) and its number, printed under the address.", "empty"),
    r("Default currency", "INR, USD, SGD, EUR, GBP, AUD, CAD or AED; each invoice can use another. Razorpay needs international payments switched on for anything but INR.", "USD"),
    r("Payment due (days)", "The due date of a new invoice is this many days after its date.", "14"),
    r("Default tax label / Default tax rate (%)", "The tax a new invoice starts with (GST, VAT), added on top of the lines. Empty means no tax.", "none"),
    r("Number prefix", "Invoices are numbered PREFIX-YEAR-0001 in order; the sequence starts again each year and no number is skipped or reused.", "INV"),
    r("Payment details and terms", "Printed at the end of every invoice: bank account for transfers, late-payment terms.", "empty"),
    r("Add a Razorpay payment link to every invoice", "The client gets a Pay button and the invoice is marked paid when Razorpay confirms the payment. Off: invoices are paid by bank transfer and marked paid by hand.", "on"),
  ],
};

/** Settings → Python practice → Python practice (lib/practice/settings.ts DEFAULT_SETTINGS; labels from app/admin/settings/sections/practice.tsx). */
function practiceGroup(): SettingsGroup {
  const on = (v: boolean) => (v ? "on" : "off");
  const d = PRACTICE;
  return {
    id: "practice",
    area: areaOf("practice"),
    title: "Python practice",
    description: "Execution, quotas, the AI tutor, the public leaderboard and retention for /python-practice. Saved together with Save settings.",
    href: settingsHref("practice"),
    rows: [
      r("Allow running and submitting code", "The switch for the code runner; off, readers can read problems but not run them.", on(d.execution.enabled)),
      r("Runtimes (id | label | on/off, one per line)", "Ids must match EXECUTOR_RUNTIMES in the executor deployment.", d.execution.runtimes.map((x) => `${x.id} | ${x.label} | ${x.enabled ? "on" : "off"}`).join("; ")),
      r("Default runtime", undefined, d.execution.defaultRuntime),
      r("Max seconds per test / Max seconds per run", "Time limits of one test and of a whole run.", `${d.execution.perTestSeconds} / ${d.execution.totalSeconds}`),
      r("Max memory (MB)", undefined, String(d.execution.memoryMb)),
      r("Runs per user per hour / Submissions per user per hour / Concurrent runs per user", undefined, `${d.quotas.runsPerHour} / ${d.quotas.submitsPerHour} / ${d.quotas.maxPending}`),
      r("AI requests per user per day", "A fairness limit per person. The money limit is the tutor key's budget in LiteLLM.", String(d.quotas.aiRequestsPerDay)),
      r("Enable the AI tutor", undefined, on(d.ai.enabled)),
      r("Timeout (ms) / Max output tokens", undefined, `${d.ai.timeoutMs} / ${d.ai.maxOutputTokens}`),
      r("Public leaderboard (opt-in per user)", undefined, on(d.leaderboard.enabled)),
      r("Keep activity events (days) / Keep submitted code (days)", undefined, `${d.retention.activityDays} / ${d.retention.codeDays}`),
    ],
  };
}

export function settingsReference(): SettingsGroup[] {
  return [
    ...APPEARANCE.map((g) => ({ ...g, area: "Appearance", href: `/admin/appearance?section=${g.id === "appearance-hire-me" ? "hireMe" : g.id.replace("appearance-", "")}` })),
    ...INTEGRATIONS,
    ...runtimeGroups(),
    INVOICES,
    DISTRIBUTION,
    practiceGroup(),
    ...seoGroups(),
    mcpGroup(),
  ];
}

/** Every Automation & AI setting path (for tests: the reference must cover them all). */
export const seoSettingPaths = () => Object.keys(DEFAULT_SEO_SETTINGS).filter((k) => k !== "llmKey").flatMap((s) => leafPaths(getPath(DEFAULT_SEO_SETTINGS as unknown as Json, s) ?? {}, [s]));
