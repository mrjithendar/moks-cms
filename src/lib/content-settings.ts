/**
 * Editorial calendar → Settings: the one workspace for every content setting (D-166). Its vertical navigation is this
 * list of groups, in order; each group is either a set of settings sections (lib/settings-areas.ts, drawn stacked on
 * /admin/calendar/settings?group=<id>) or a page that manages records (Content sources, Content topics, Profiles &
 * playground) at its own address, drawn inside the same workspace.
 *
 * Pure and dependency-free apart from lib/settings-areas.ts, so the pages, the navigation and the tests share it.
 * Adding a content setting: add its section to lib/settings-areas.ts under category "editorial" (with a subgroup) or
 * "content"; it then appears in its group here without a change to this file. A new group of the editorial category
 * (SETTINGS_SUBGROUPS.editorial) needs a line in GROUP_META, which a test checks.
 */

import type { MenuIconName } from "./admin-menu";
import { CALENDAR_SETTINGS_PATH, SETTINGS_SECTIONS, SETTINGS_SUBGROUPS, settingsCategory, settingsSection, settingsSectionAnchor, type SettingsSectionDef } from "./settings-areas";

type EditorialSubgroup = (typeof SETTINGS_SUBGROUPS.editorial)[number]["id"];
export type ContentSettingsGroupId = EditorialSubgroup | "content" | "sources" | "topics" | "profiles";
export type ContentSettingsPart = "workflow" | "library";

export type ContentSettingsGroup = {
  id: ContentSettingsGroupId;
  label: string;
  description: string;
  icon: MenuIconName;
  part: ContentSettingsPart;
  /** Settings sections drawn on the workspace page, or a page of its own that manages records. */
  source: { kind: "sections"; category: "editorial"; subgroup: EditorialSubgroup } | { kind: "sections"; category: "content" } | { kind: "page"; href: string };
};

/** The headings the navigation lists its groups under. */
export const CONTENT_SETTINGS_PARTS: readonly { id: ContentSettingsPart; label: string }[] = [
  { id: "workflow", label: "Editorial workflow" },
  { id: "library", label: "Content" },
];

/** What each editorial group is about (its sections are the registry's), and its icon. */
const GROUP_META: Record<EditorialSubgroup, { description: string; icon: MenuIconName }> = {
  discovery: { icon: "search", description: "Where topics come from: what the Topic discovery flow reads, X topic spikes, and how content sources are fetched." },
  planning: { icon: "editorial", description: "How discovered topics become calendar entries: keyword opportunities, the rules on top of validation, and how valid topics are ranked and scheduled." },
  generation: { icon: "ai", description: "How each article and its images are written: research checks, models and quality gates, image and video generation, limits, labels and alt text." },
  publishing: { icon: "send", description: "What the automation may publish, and when: the publishing policy, the emergency pause, limits, publishing times and the preparation lead." },
  promotion: { icon: "megaphone", description: "Where published articles are promoted: channels, subreddits, link tags and limits." },
  reports: { icon: "history", description: "The SEO-AI reports and who receives them, and where the history of every step of the workflow is kept." },
};

export const CONTENT_SETTINGS_GROUPS: readonly ContentSettingsGroup[] = [
  ...SETTINGS_SUBGROUPS.editorial.map((g): ContentSettingsGroup => ({ id: g.id, label: g.label, ...GROUP_META[g.id], part: "workflow", source: { kind: "sections", category: "editorial", subgroup: g.id } })),
  {
    id: "content",
    label: settingsCategory("content")!.label,
    description: "Content types and what a new post starts with, members-only articles, comments and moderation, and how titles and meta descriptions are built.",
    icon: "posts",
    part: "library",
    source: { kind: "sections", category: "content" },
  },
  { id: "sources", label: "Content sources", description: "The feeds and official APIs content flows read, for news and for any other content.", icon: "rss", part: "library", source: { kind: "page", href: "/admin/content/sources" } },
  { id: "topics", label: "Content topics", description: "The topics every content flow files items under, each mapped to one of the site's categories, and the classifier that learns them.", icon: "tag", part: "library", source: { kind: "page", href: "/admin/content/topics" } },
  { id: "profiles", label: "Profiles & playground", description: "Versioned writing and image profiles that content flows write with, and a playground to compare versions.", icon: "profile", part: "library", source: { kind: "page", href: "/admin/content/profiles" } },
];

const BY_ID = new Map(CONTENT_SETTINGS_GROUPS.map((g) => [g.id, g]));

/** The group with this id (`?group=`, or `?tab=` as the page's tabs were addressed before D-166), if there is one. */
export const contentSettingsGroup = (id: string | undefined | null): ContentSettingsGroup | undefined => (id ? BY_ID.get(id as ContentSettingsGroupId) : undefined);

/** The group a page opens on when the address names none. */
export const DEFAULT_CONTENT_SETTINGS_GROUP = CONTENT_SETTINGS_GROUPS[0]!;

/** Where a group is: the workspace page with `?group=`, or its own page. */
export function contentSettingsGroupHref(g: ContentSettingsGroup): string {
  return g.source.kind === "page" ? g.source.href : `${CALENDAR_SETTINGS_PATH}?group=${g.id}`;
}

/** The registry's sections of a group, in order (all of them: the page leaves out those that are not shown now). */
export function sectionsOfGroup(g: ContentSettingsGroup): SettingsSectionDef[] {
  const src = g.source;
  if (src.kind === "page") return [];
  return SETTINGS_SECTIONS.filter((s) => s.category === src.category && (src.category === "content" || s.subgroup === src.subgroup));
}

/** The group that holds a section (by its id or an old id), if it is a content setting. */
export function groupOfSection(sectionId: string): ContentSettingsGroup | undefined {
  const s = settingsSection(sectionId);
  if (!s) return undefined;
  return CONTENT_SETTINGS_GROUPS.find((g) => sectionsOfGroup(g).some((x) => x.id === s.id));
}

/** The element a section is drawn in on the workspace page; `?section=<id>` scrolls to it (as in Admin settings, D-169). */
export const contentSectionAnchor = settingsSectionAnchor;
