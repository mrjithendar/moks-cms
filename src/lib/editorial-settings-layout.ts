/**
 * Which forms Editorial → Editorial settings draws, in which sections, and on which of its pages (D-310, D-319).
 *
 * D-319 put the thirteen sections on four pages (Editorial settings and its sub-pages Discovery, Writing and Publishing);
 * Phase 03 (D-342, the owner's spec) puts them back on one full-width, searchable page with no sub-items, and the
 * sub-pages' addresses open the first section each held.
 *
 * Kept apart from lib/editorial-settings.ts and dependency-free so lib/settings-areas.ts can ask which page holds a
 * registry section (settingsHref then opens that page) without importing the page's other helpers.
 */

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
 * The pages of Editorial settings. Phase 03 (D-342, the owner's spec "one dedicated full-width Editorial Settings
 * page"): one page again, `main`, with every section; D-319's sub-pages Discovery, Writing and Publishing are old
 * addresses (LEGACY_EDITORIAL_SETTINGS_PAGES) that open it.
 */
export type EditorialSettingsPageId = "main";

/** The sections each page draws, in page order (every section, once, in the brief's order). */
export const EDITORIAL_SETTINGS_PAGE_SECTIONS: Readonly<Record<EditorialSettingsPageId, readonly EditorialSettingsSectionId[]>> = {
  main: ["general", "content-types", "content-sources", "topic-discovery", "topic-validation", "ranking-scheduling", "content-writing", "research", "images", "quality", "publishing", "comments", "notifications"],
};

/** D-319's sub-pages (D-319 to Phase 03) and the section each one's address opens on the one page. */
export const LEGACY_EDITORIAL_SETTINGS_PAGES = {
  discovery: "content-sources",
  writing: "content-writing",
  publishing: "publishing",
} as const satisfies Record<string, EditorialSettingsSectionId>;
export type LegacyEditorialSettingsPage = keyof typeof LEGACY_EDITORIAL_SETTINGS_PAGES;

/** The page a section is drawn on. */
export function editorialPageOfSection(id: EditorialSettingsSectionId): EditorialSettingsPageId {
  for (const [page, ids] of Object.entries(EDITORIAL_SETTINGS_PAGE_SECTIONS) as [EditorialSettingsPageId, readonly EditorialSettingsSectionId[]][]) if (ids.includes(id)) return page;
  return "main";
}

/**
 * Registry sections drawn as several panels, in different sections (one setting each, never twice): the publishing
 * form's policy and pause are Publishing's, its slots, limits and preparation lead are Ranking and Scheduling's.
 */
export const SPLIT_SECTIONS: Record<string, readonly EditorialPanelId[]> = {
  "editorial-publishing": ["publishing-policy", "publishing-schedule"],
};

/**
 * The page holding a registry section (by its own id, not an old one); a split one is on the page of its first panel.
 * Undefined for a section this page does not draw.
 */
export function editorialPageOfRegistrySection(id: string): EditorialSettingsPageId | undefined {
  const panel = SPLIT_SECTIONS[id]?.[0];
  const sec = EDITORIAL_SETTINGS_SECTIONS.find((x) => x.entries.some((e) => (panel ? e.kind === "panel" && e.id === panel : e.kind === "section" && e.id === id)));
  return sec ? editorialPageOfSection(sec.id) : undefined;
}
