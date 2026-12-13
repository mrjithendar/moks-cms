/**
 * Editorial → Settings: the ten areas every content setting lives in (D-211, replacing D-166's ten groups and their
 * in-page navigation). The sidebar's Settings item expands to these areas (lib/admin-menu.ts), and each area is one
 * page of collapsible panels at /admin/calendar/settings?group=<id>. Nothing else lists them, so there is no second
 * menu inside the page.
 *
 * An area is made of settings sections of the registry (lib/settings-areas.ts, categories "editorial" and "content"),
 * plus, for two areas, something that is not a registry section: Calendar & connections draws the connected calendar
 * (D-186), and Library links to the three record pages (Content sources, Topic categories, Writing & image profiles),
 * which keep their own addresses.
 *
 * Pure and dependency-free apart from lib/settings-areas.ts, so the pages, the menu and the tests share it. Adding a
 * content setting: add its section to lib/settings-areas.ts under category "editorial" (with a subgroup) or "content";
 * it then lands in the area of its subgroup (AREA_OF_SUBGROUP) unless SECTION_AREA places it elsewhere. A test checks
 * that every content section is in exactly one area.
 */

import type { MenuIconName } from "./admin-menu";
import { CALENDAR_SETTINGS_PATH, SETTINGS_SECTIONS, SETTINGS_SUBGROUPS, settingsSection, settingsSectionAnchor, type SettingsSectionDef } from "./settings-areas";

type EditorialSubgroup = (typeof SETTINGS_SUBGROUPS.editorial)[number]["id"];
export type ContentSettingsGroupId = "calendar" | "discovery" | "planning" | "writing" | "media" | "publishing" | "promotion" | "reports" | "content" | "library";

/** A page of its own that the Library area lists (records, not settings: each keeps its address). */
export type LibraryPage = { id: "sources" | "topics" | "profiles"; label: string; description: string; href: string };

/**
 * `audit`: where a save of this area's settings is recorded in the audit log, for the "Last changed" line: exact
 * targets (a settings document's key, a runtime group id) and action prefixes. An area without one shows no line.
 */
export type ContentSettingsGroup = {
  id: ContentSettingsGroupId;
  label: string;
  description: string;
  icon: MenuIconName;
  audit: { targets: readonly string[]; actions?: readonly string[] };
};

export const CONTENT_SETTINGS_GROUPS: readonly ContentSettingsGroup[] = [
  {
    id: "calendar",
    label: "Calendar & connections",
    description: "The calendar your editorial dates live in (Google Calendar, Microsoft 365 / Teams or iCal), importing between calendars, and the editorial time zone.",
    icon: "editorial",
    audit: { targets: [], actions: ["seo.calendars."] },
  },
  {
    id: "discovery",
    label: "Topic discovery",
    description: "Where topics come from: what the hourly discovery flow reads (X, DataForSEO, the content sources, Search Console gaps, content ideas), X topic spikes, and how sources are fetched.",
    icon: "search",
    audit: { targets: ["editorial_discovery"] },
  },
  {
    id: "planning",
    label: "Validation & planning",
    description: "How discovered topics become calendar entries: the rules on top of validation, how valid topics are ranked, how many are scheduled per run, and keyword opportunities.",
    icon: "tag",
    audit: { targets: ["editorial_validation", "editorial_ranking"] },
  },
  {
    id: "writing",
    label: "Research & writing",
    description: "How each article is researched and written: the research checks, the models and drafting settings, and the quality gate before review.",
    icon: "ai",
    audit: { targets: ["editorial_research", "editorial_quality"] },
  },
  {
    id: "media",
    label: "Images & media",
    description: "Featured and in-article images, infographics and video: the models behind Generate, how many images a draft gets, generation limits, AI labels and alt text.",
    icon: "media",
    audit: { targets: ["editorial_images", "media-limits", "media-ai-label", "media-alt-text", "media-generation"] },
  },
  {
    id: "publishing",
    label: "Publishing & approval",
    description: "What the automation may publish, and when: the publishing policy and approvals, the emergency pause, limits, publishing times, the preparation lead and stuck-item alerts.",
    icon: "send",
    audit: { targets: ["editorial_automation", "editorial_stuck_alerts"] },
  },
  {
    id: "promotion",
    label: "Promotion",
    description: "Where published articles are promoted: channels, subreddits, link tags and limits.",
    icon: "megaphone",
    audit: { targets: ["promotion"] },
  },
  {
    id: "reports",
    label: "Reports & history",
    description: "The SEO-AI reports and who receives them, and where the history of every step of the workflow is kept.",
    icon: "history",
    audit: { targets: [] },
  },
  {
    id: "content",
    label: "Content defaults",
    description: "Content types and what a new post starts with, members-only articles, comments and moderation, and how titles and meta descriptions are built.",
    icon: "posts",
    audit: { targets: ["members", "comments", "content-structure", "title-templates"] },
  },
  {
    id: "library",
    label: "Library",
    description: "The records content flows work from: the content sources they read, the topic categories they file items under, and the writing and image profiles they write with.",
    icon: "pages",
    audit: { targets: [] },
  },
];

export const LIBRARY_PAGES: readonly LibraryPage[] = [
  { id: "sources", label: "Content sources", description: "The feeds and official APIs content flows read, for news and for any other content.", href: "/admin/content/sources" },
  { id: "topics", label: "Topic categories", description: "The topics every content flow files items under, each mapped to one of the site's categories, and the classifier that learns them.", href: "/admin/content/topics" },
  { id: "profiles", label: "Writing & image profiles", description: "Versioned writing and image profiles that content flows write with, and a playground to compare versions.", href: "/admin/content/profiles" },
];

/** The area each editorial heading of the registry falls in, unless SECTION_AREA names one for the section. */
const AREA_OF_SUBGROUP: Record<EditorialSubgroup, ContentSettingsGroupId> = {
  discovery: "discovery",
  planning: "planning",
  generation: "writing",
  publishing: "publishing",
  promotion: "promotion",
  reports: "reports",
};

/** Sections that sit in another area than their registry heading's (images apart from writing; the quality gate with writing). */
const SECTION_AREA: Record<string, ContentSettingsGroupId> = {
  "media-generation": "media",
  "draft-images": "media",
  "media-limits": "media",
  "media-ai-label": "media",
  "media-alt-text": "media",
  "quality-review": "writing",
};

/** Old addresses of the groups (D-166 `?group=`, D-159 `?tab=`), and the record pages, by the area they are in now. */
const ALIASES: Record<string, ContentSettingsGroupId> = {
  generation: "writing",
  sources: "library",
  topics: "library",
  profiles: "library",
  connect: "calendar",
};

const BY_ID = new Map(CONTENT_SETTINGS_GROUPS.map((g) => [g.id as string, g]));

/** The area with this id, or the area an old group id is in now (`?group=` / `?tab=`), if there is one. */
export const contentSettingsGroup = (id: string | undefined | null): ContentSettingsGroup | undefined => (id ? (BY_ID.get(id) ?? BY_ID.get(ALIASES[id] ?? "")) : undefined);

/** The area a page opens on when the address names none. */
export const DEFAULT_CONTENT_SETTINGS_GROUP = CONTENT_SETTINGS_GROUPS[0]!;

/** Where an area is. */
export const contentSettingsGroupHref = (g: Pick<ContentSettingsGroup, "id">): string => `${CALENDAR_SETTINGS_PATH}?group=${g.id}`;

/** The area a content section belongs to; undefined for a section of another category. */
export function areaOfSection(s: SettingsSectionDef): ContentSettingsGroupId | undefined {
  if (s.category === "content") return SECTION_AREA[s.id] ?? "content";
  if (s.category !== "editorial") return undefined;
  return SECTION_AREA[s.id] ?? (s.subgroup ? AREA_OF_SUBGROUP[s.subgroup as EditorialSubgroup] : undefined);
}

/** The registry's sections of an area, in registry order (all of them: the page leaves out those not shown now). */
export function sectionsOfGroup(g: Pick<ContentSettingsGroup, "id">): SettingsSectionDef[] {
  return SETTINGS_SECTIONS.filter((s) => areaOfSection(s) === g.id);
}

/** The area that holds a section (by its id or an old id), if it is a content setting. */
export function groupOfSection(sectionId: string): ContentSettingsGroup | undefined {
  const s = settingsSection(sectionId);
  const id = s && areaOfSection(s);
  return id ? BY_ID.get(id) : undefined;
}

/**
 * The area an address of /admin/calendar/settings shows: `?group=` (or the older `?tab=`, either possibly an old group
 * id), else the area of `?section=`, else the first area. The menu marks it current with this (lib/admin-menu.ts).
 */
export function areaOfQuery(get: (name: string) => string | null | undefined): ContentSettingsGroup {
  const section = get("section");
  return contentSettingsGroup(get("group") ?? get("tab")) ?? (section ? groupOfSection(section) : undefined) ?? DEFAULT_CONTENT_SETTINGS_GROUP;
}

/** The Library area holds these addresses: on one of them, the menu marks Library current. */
export const libraryPageOf = (pathname: string): LibraryPage | undefined => LIBRARY_PAGES.find((p) => pathname === p.href || pathname.startsWith(`${p.href}/`));

/** The element a section is drawn in on an area's page; `?section=<id>` opens and scrolls to it (as in Admin settings, D-169). */
export const contentSectionAnchor = settingsSectionAnchor;
