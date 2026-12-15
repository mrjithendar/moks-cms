/**
 * Editorial → Editorial Settings (D-310, admin redesign Phase 6): ONE full-width page of vertically stacked expandable
 * sections, with one search box, replacing D-211's ten areas that the menu's Settings item opened to. No tabs, no
 * second list of areas, no nested menu: every editorial and content setting is on this page, under the sections the
 * owner's redesign brief (2026-12-15, section 8) names, in its order.
 *
 * A section holds entries. An entry is one form, or one read-only view, that already exists:
 *   - a section of the settings registry (lib/settings-areas.ts, categories "editorial" and "content"), drawn by its
 *     render in app/admin/settings/sections (same forms, same stores, same values);
 *   - or a PANEL: something that is not a registry section (the connected calendar, the time zone, the links to the
 *     record pages, and the two halves of the publishing form).
 * Each setting has one place (the brief: "Keep each setting in one canonical location"); a test checks that every
 * content section of the registry is in exactly one entry here.
 *
 * The brief's sections with no setting in the code yet (Diagrams, Lab Verification) are not drawn: the brief says not
 * to add placeholders. They, and the settings the brief lists that do not exist yet, are FUTURE_EDITORIAL_SETTINGS,
 * which the decision record lists as future work.
 *
 * Pure and dependency-free apart from lib/settings-areas.ts, so the page, the user guide and the tests share it.
 */

import { CALENDAR_SETTINGS_PATH, SETTINGS_SECTIONS, settingsKeptInCalendar, settingsSection, settingsSectionAnchor, type SettingsSectionDef } from "./settings-areas";

/** The page. Kept at its address (D-211's Editorial → Settings) so every saved form, link and bookmark still opens it. */
export const EDITORIAL_SETTINGS_PATH = CALENDAR_SETTINGS_PATH;

export type EditorialSettingsSectionId =
  | "general"
  | "content-types"
  | "content-sources"
  | "topic-discovery"
  | "topic-validation"
  | "ranking-scheduling"
  | "content-writing"
  | "research"
  | "images"
  | "quality"
  | "publishing"
  | "comments"
  | "notifications";

/** Entries that are not registry sections (drawn by the page itself). */
export type EditorialPanelId =
  | "connected-calendar"
  | "time-zone"
  | "publishing-policy"
  | "publishing-schedule"
  | "links-sources"
  | "links-topics"
  | "links-profiles";

export type EditorialSettingsEntry = { kind: "section"; id: string } | { kind: "panel"; id: EditorialPanelId };

export type EditorialSettingsSection = {
  id: EditorialSettingsSectionId;
  label: string;
  description: string;
  /** More words the search finds the whole section by. */
  keywords: readonly string[];
  entries: readonly EditorialSettingsEntry[];
};

const s = (id: string): EditorialSettingsEntry => ({ kind: "section", id });
const p = (id: EditorialPanelId): EditorialSettingsEntry => ({ kind: "panel", id });

/** What a panel is called and found by (registry sections bring their own). */
export const EDITORIAL_PANELS: Record<EditorialPanelId, { label: string; description: string; keywords: readonly string[] }> = {
  "connected-calendar": {
    label: "Connected calendar",
    description:
      "The calendar your editorial dates live in: Google Calendar, Microsoft 365 (Outlook / Teams) or an iCal calendar. Every dated item becomes an event there, and moving or deleting an event there changes the item here. Nothing is published from the calendar: a moved post waits for you to press Schedule. Calendars are connected, chosen and imported in Integrations → Connected calendars, which keeps their sign-ins and app passwords.",
    keywords: ["google", "microsoft", "outlook", "teams", "ical", "caldav", "import", "sync", "events", "calendar"],
  },
  "time-zone": {
    label: "Time zone",
    description: "The time zone of every calendar date, publishing time and scheduling slot. It is the site's one time zone, set in the site's configuration file (site.json, timeZone), not here.",
    keywords: ["time zone", "timezone", "ist", "utc", "local time", "scheduling time zone"],
  },
  "publishing-policy": {
    label: "Publishing policy and approval",
    description: "What happens to a calendar item once its draft and cover pass every check (publish automatically, propose a date for approval, or drafts only), whether a person's approval is required, and the emergency pause.",
    keywords: ["publishing policy", "auto publish", "automatic publishing", "manual approval", "approval", "require approval", "pause", "emergency stop", "drafts only"],
  },
  "publishing-schedule": {
    label: "Publication slots and limits",
    description: "How many articles may go out a day and a week, the minutes between two, the publishing times (slots) the automation picks from, and how many hours before publication writing starts.",
    keywords: ["publication slots", "slots", "publishing times", "publishing frequency", "limits", "per day", "per week", "gap", "minutes between", "preparation", "lead time", "schedule"],
  },
  "links-sources": {
    label: "Content sources",
    description: "The feeds and official APIs topic discovery and the content flows read: add, edit, turn on or off, and test each source on its own page. Their credentials stay in Integrations.",
    keywords: ["sources", "feeds", "rss", "atom", "api", "source eligibility", "source preferences"],
  },
  "links-topics": {
    label: "Topic categories",
    description: "The topics every content flow files items under, each mapped to one of the site's categories, and the classifier that learns them.",
    keywords: ["topic categories", "classifier", "taxonomy", "mapping"],
  },
  "links-profiles": {
    label: "Writing & image profiles",
    description: "Versioned writing and image profiles the content flows write with (style, audience, tone, length, structure), and a playground to compare versions.",
    keywords: ["writing style", "tone of voice", "target audience", "article length", "article structure", "technical depth", "author guidelines", "templates", "profiles", "image style"],
  },
};

/** The record pages the link panels open. */
export const EDITORIAL_LINKS: Record<"links-sources" | "links-topics" | "links-profiles", string> = {
  "links-sources": "/admin/content/sources",
  "links-topics": "/admin/content/topics",
  "links-profiles": "/admin/content/profiles",
};

/** The sections, in the brief's order. */
export const EDITORIAL_SETTINGS_SECTIONS: readonly EditorialSettingsSection[] = [
  {
    id: "general",
    label: "General",
    description: "The editorial time zone, the calendar your dates live in, and where the history of the workflow is kept.",
    keywords: ["general", "editorial preferences", "language"],
    entries: [p("time-zone"), p("connected-calendar"), s("editorial-history")],
  },
  {
    id: "content-types",
    label: "Content Types",
    description: "The kinds of content the site publishes (articles, news, tutorials, analysis and the rest), what a new post starts with (author, category, type), and the topic categories content flows file under.",
    keywords: ["content types", "articles", "news", "tutorials", "analysis", "default author", "default category", "default content type"],
    entries: [s("content-structure"), p("links-topics")],
  },
  {
    id: "content-sources",
    label: "Content Sources",
    description: "How sources are fetched for discovery and the content flows, and the Content sources page where each source is managed.",
    keywords: ["content sources", "source quality", "source refresh", "fetching"],
    entries: [p("links-sources"), s("content-fetching")],
  },
  {
    id: "topic-discovery",
    label: "Topic Discovery",
    description: "What the hourly discovery flow reads and how often (X, DataForSEO keyword seeds, the content sources, Search Console gaps, content ideas), X topic spikes, your own topics and keyword opportunities.",
    keywords: ["discovery frequency", "source intervals", "keyword seeds", "topic preferences", "discovery limits", "duplicate detection"],
    entries: [s("topic-discovery"), s("x-topic-spikes"), s("topics")],
  },
  {
    id: "topic-validation",
    label: "Topic Validation",
    description: "The rules on top of the Editorial Strategist's verdicts: demand minimums, and what happens to a topic one of your articles already covers.",
    keywords: ["relevance thresholds", "topic quality", "duplicate thresholds", "existing content overlap", "validation retry"],
    entries: [s("topic-validation")],
  },
  {
    id: "ranking-scheduling",
    label: "Ranking and Scheduling",
    description: "How valid topics are ranked and how many are scheduled each run, and the publication slots and limits every scheduled item has to fit.",
    keywords: ["ranking", "scheduling", "topic scoring", "maximum scheduled topics", "publication slots", "publishing frequency", "scheduling time zone", "seo weighting", "trending weighting", "relevance weighting"],
    entries: [s("topic-ranking"), p("publishing-schedule")],
  },
  {
    id: "content-writing",
    label: "Content Writing",
    description: "How articles are drafted (models, drafting and quality settings of the content flows) and the writing profiles they write with.",
    keywords: ["content writing", "writing style", "target audience", "tone of voice", "article length", "article structure", "technical depth", "author guidelines", "content templates"],
    entries: [s("ai"), p("links-profiles")],
  },
  {
    id: "research",
    label: "Research",
    description: "What an article's research must have read before it is written: independent sources, web search, and the researcher's limits.",
    keywords: ["research requirements", "reference requirements", "citation policy", "source quality", "content freshness", "rag grounding"],
    entries: [s("research-checks")],
  },
  {
    id: "images",
    label: "Images",
    description: "Featured and in-article images, infographics and video: the models behind Generate, how many images a draft gets, generation limits, AI labels and alt text.",
    keywords: ["featured images", "article images", "infographics", "image generation preferences", "alt text", "captions", "image descriptions"],
    entries: [s("media-generation"), s("draft-images"), s("media-limits"), s("media-ai-label"), s("media-alt-text")],
  },
  {
    id: "quality",
    label: "Quality Controls",
    description: "The quality gate every draft passes before review: content, SEO, image and workflow checks, and your duplicate and image size limits.",
    keywords: ["quality controls", "factual accuracy", "citation verification", "originality", "readability", "seo validation", "required content checks"],
    entries: [s("quality-review")],
  },
  {
    id: "publishing",
    label: "Publishing",
    description: "What the automation may publish and whether a person approves it, the emergency pause, members-only articles, how titles and descriptions are built, and promotion after publication.",
    keywords: ["publishing", "automatic publishing", "manual approval", "publication restrictions", "scheduling policy", "publication validation"],
    entries: [p("publishing-policy"), s("members"), s("title-templates"), s("promotion")],
  },
  {
    id: "comments",
    label: "Comments",
    description: "Whether readers can comment, whether new comments wait for a moderator, and how long they can be edited.",
    keywords: ["moderation preferences", "spam controls", "discussion settings"],
    entries: [s("comments")],
  },
  {
    id: "notifications",
    label: "Editorial Notifications",
    description: "Which editorial events notify: stuck or failed items, and the SEO-AI reports. Recipients and delivery are set in Administration (Email & notifications).",
    keywords: ["notifications", "alerts", "discovery failures", "draft failures", "image generation failures", "approval requests", "publishing failures", "email"],
    entries: [s("stuck-alerts"), s("reports")],
  },
];

/**
 * The brief's sections and settings that have no setting in the code yet. Not drawn (no placeholders); listed in the
 * decision record as future work.
 */
export const FUTURE_EDITORIAL_SETTINGS: readonly { section: string; missing: readonly string[] }[] = [
  { section: "General", missing: ["Language (the site language is fixed in code: en)", "Default author, category and content type as settings (fixed in code today)"] },
  { section: "Content Sources", missing: ["Source quality requirements and source eligibility per source"] },
  { section: "Topic Validation", missing: ["Validation retry policy (the 24-hour hold and 3 attempts are fixed in code)", "Semantic duplicate threshold as a setting"] },
  { section: "Diagrams", missing: ["Mermaid, draw.io and architecture diagram generation: no diagram stage exists yet"] },
  { section: "Lab Verification", missing: ["Enable or disable, requirements, timeout, evidence, retry and failure behaviour for editorial lab runs (the lab's limits are read-only in AI Settings, set in Git)"] },
  { section: "Images", missing: ["Captions and image descriptions as settings"] },
  { section: "Editorial Notifications", missing: ["Choosing events one by one (discovery, draft, image, lab failures, approval requests, publishing results); only stuck items and reports exist"] },
];

/** The entry the address names with `?section=<id>` (a registry section, by its id or an old id) or `?panel=<id>`. */
export const entryKey = (e: EditorialSettingsEntry) => `${e.kind}:${e.id}`;

/** Where an entry is drawn on the page; registry sections keep their anchors (`#section-<id>`), as before. */
export const entryAnchor = (e: EditorialSettingsEntry) => (e.kind === "section" ? settingsSectionAnchor(e.id) : `editorial-${e.id}`);

/** Where a section is drawn on the page. */
export const editorialSectionAnchor = (id: EditorialSettingsSectionId) => `editorial-settings-${id}`;

/** The address of a section of the page. */
export const editorialSettingsHref = (id: EditorialSettingsSectionId) => `${EDITORIAL_SETTINGS_PATH}?open=${id}#${editorialSectionAnchor(id)}`;

const BY_ID = new Map(EDITORIAL_SETTINGS_SECTIONS.map((x) => [x.id as string, x]));

export const editorialSettingsSection = (id: string | null | undefined) => (id ? BY_ID.get(id) : undefined);

/**
 * Registry sections drawn as several panels, in different sections (one setting each, never twice): the publishing
 * form's policy and pause are Publishing's, its slots, limits and preparation lead are Ranking and Scheduling's.
 */
export const SPLIT_SECTIONS: Record<string, readonly EditorialPanelId[]> = {
  "editorial-publishing": ["publishing-policy", "publishing-schedule"],
};

/** The section holding a registry section (by its id or an old id); a split one opens the section of its first panel. */
export function sectionOfSetting(sectionId: string): EditorialSettingsSection | undefined {
  const def = settingsSection(sectionId);
  if (!def) return undefined;
  const split = SPLIT_SECTIONS[def.id];
  if (split) return sectionOfPanel(split[0]!);
  return EDITORIAL_SETTINGS_SECTIONS.find((x) => x.entries.some((e) => e.kind === "section" && e.id === def.id));
}

/** The section holding a panel. */
export const sectionOfPanel: (id: string) => EditorialSettingsSection | undefined = (id) => EDITORIAL_SETTINGS_SECTIONS.find((x) => x.entries.some((e) => e.kind === "panel" && e.id === id));

/**
 * D-211's areas (`?group=`, and D-166's `?group=` / D-159's `?tab=` ids before them) by the section they open now, so
 * the menu's area links and bookmarks keep working (`?group=calendar` opens General, which links to Integrations →
 * Connected calendars).
 */
const OLD_AREAS: Record<string, EditorialSettingsSectionId> = {
  calendar: "general",
  connect: "general",
  discovery: "topic-discovery",
  planning: "ranking-scheduling",
  writing: "content-writing",
  generation: "content-writing",
  media: "images",
  publishing: "publishing",
  promotion: "publishing",
  reports: "notifications",
  content: "content-types",
  library: "content-sources",
  sources: "content-sources",
  topics: "content-types",
  profiles: "content-writing",
};

/**
 * The section an address opens: `?open=<section>`, else the section of `?section=<registry id>`, else of `?panel=`,
 * else an old area (`?group=` / `?tab=`). None when the address names nothing (the page then opens no section).
 */
export function sectionOfQuery(get: (name: string) => string | null | undefined): EditorialSettingsSection | undefined {
  const open = editorialSettingsSection(get("open"));
  if (open) return open;
  const section = get("section");
  const bySection = section ? sectionOfSetting(section) : undefined;
  if (bySection) return bySection;
  const panel = get("panel");
  const byPanel = panel ? sectionOfPanel(panel) : undefined;
  if (byPanel) return byPanel;
  const old = get("group") ?? get("tab");
  return old ? editorialSettingsSection(OLD_AREAS[old] ?? old) : undefined;
}

/** Every registry section this page holds, in page order. */
export const editorialRegistrySections = (): SettingsSectionDef[] =>
  EDITORIAL_SETTINGS_SECTIONS.flatMap((x) => x.entries.filter((e) => e.kind === "section").map((e) => settingsSection(e.id)!));

/** The content sections of the registry (what this page must hold, each once). */
export const contentRegistrySections = () => SETTINGS_SECTIONS.filter((x) => settingsKeptInCalendar(x.category));
