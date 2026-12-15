/**
 * Editorial → Editorial Settings (D-310, admin redesign Phase 6): full-width pages of vertically stacked expandable
 * sections, with one search box, replacing D-211's ten areas that the menu's Settings item opened to. No tabs, no
 * second list of areas: every editorial and content setting is in one of the sections the owner's redesign brief
 * (2026-12-15, section 8) names, in its order. Since D-319 the sections are on four pages, Editorial settings and its
 * three sub-pages in the menu (Discovery, Writing, Publishing: lib/editorial-settings-layout.ts says which section is
 * where); every old address of a section opens the page that holds it, and each page's search also finds the sections
 * of the other three and links to them.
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
 * Pure and dependency-free apart from lib/settings-areas.ts and lib/editorial-settings-layout.ts, so the pages, the user
 * guide and the tests share it.
 */

import {
  EDITORIAL_SETTINGS_PAGE_SECTIONS,
  EDITORIAL_SETTINGS_SECTIONS,
  editorialPageOfSection,
  SPLIT_SECTIONS,
  type EditorialPanelId,
  type EditorialSettingsEntry,
  type EditorialSettingsPageId,
  type EditorialSettingsSection,
  type EditorialSettingsSectionId,
} from "./editorial-settings-layout";
import { CALENDAR_SETTINGS_PATH, editorialSettingsPagePath, SETTINGS_SECTIONS, settingsKeptInCalendar, settingsSection, settingsSectionAnchor, type SettingsSectionDef } from "./settings-areas";

export { EDITORIAL_SETTINGS_PAGE_SECTIONS, EDITORIAL_SETTINGS_SECTIONS, editorialPageOfSection, SPLIT_SECTIONS };
export type { EditorialPanelId, EditorialSettingsEntry, EditorialSettingsPageId, EditorialSettingsSection, EditorialSettingsSectionId };

/** The page. Kept at its address (D-211's Editorial → Settings) so every saved form, link and bookmark still opens it. */
export const EDITORIAL_SETTINGS_PATH = CALENDAR_SETTINGS_PATH;

export type EditorialSettingsPage = {
  id: EditorialSettingsPageId;
  path: string;
  /** Its heading. */
  title: string;
  /** Its name in the menu, under Editorial settings, and in the search's links to it. */
  short: string;
  description: string;
  sections: readonly EditorialSettingsSectionId[];
};

/** Editorial settings and its sub-pages (D-319), in menu order. */
export const EDITORIAL_SETTINGS_PAGES: readonly EditorialSettingsPage[] = [
  {
    id: "main",
    path: EDITORIAL_SETTINGS_PATH,
    title: "Editorial Settings",
    short: "Editorial settings",
    description:
      "The editorial time zone, the connected calendar, the content types and what a new post starts with. Discovery, Writing and Publishing hold the rest; the search finds every editorial setting. Credentials, notification channels and infrastructure stay in Administration.",
    sections: EDITORIAL_SETTINGS_PAGE_SECTIONS.main,
  },
  {
    id: "discovery",
    path: editorialSettingsPagePath("discovery"),
    title: "Discovery settings",
    short: "Discovery",
    description: "Where topics come from and how they become calendar entries: content sources, topic discovery, topic validation, and ranking and scheduling.",
    sections: EDITORIAL_SETTINGS_PAGE_SECTIONS.discovery,
  },
  {
    id: "writing",
    path: editorialSettingsPagePath("writing"),
    title: "Writing settings",
    short: "Writing",
    description: "How articles are researched, written and illustrated, and the quality gate every draft passes before review.",
    sections: EDITORIAL_SETTINGS_PAGE_SECTIONS.writing,
  },
  {
    id: "publishing",
    path: editorialSettingsPagePath("publishing"),
    title: "Publishing settings",
    short: "Publishing",
    description: "What the automation may publish and whether a person approves it, comments, and which editorial events notify.",
    sections: EDITORIAL_SETTINGS_PAGE_SECTIONS.publishing,
  },
];

export const editorialSettingsPage = (id: EditorialSettingsPageId): EditorialSettingsPage => EDITORIAL_SETTINGS_PAGES.find((x) => x.id === id)!;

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

/** Where a section is drawn on its page. */
export const editorialSectionAnchor = (id: EditorialSettingsSectionId) => `editorial-settings-${id}`;

/** The page a section is on (D-319). */
export const editorialSectionPath = (id: EditorialSettingsSectionId) => editorialSettingsPagePath(editorialPageOfSection(id));

/** The address of a section, on the page that holds it (D-319: the anchor alone cannot be redirected, so links use this). */
export const editorialSettingsHref = (id: EditorialSettingsSectionId) => `${editorialSectionPath(id)}?open=${id}#${editorialSectionAnchor(id)}`;

const BY_ID = new Map(EDITORIAL_SETTINGS_SECTIONS.map((x) => [x.id as string, x]));

export const editorialSettingsSection = (id: string | null | undefined) => (id ? BY_ID.get(id) : undefined);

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
 * The section an address opens: `?open=<section>`, else the section of `?section=<registry id>` (for a split one, of the
 * half `?panel=` names), else of `?panel=`, else an old area (`?group=` / `?tab=`). None when the address names nothing
 * (the page then opens no section). Each page sends an address naming a section of another page there (D-319).
 */
export function sectionOfQuery(get: (name: string) => string | null | undefined): EditorialSettingsSection | undefined {
  const open = editorialSettingsSection(get("open"));
  if (open) return open;
  const section = get("section");
  const panel = get("panel");
  const def = section ? settingsSection(section) : undefined;
  if (def && panel && SPLIT_SECTIONS[def.id]?.includes(panel as EditorialPanelId)) return sectionOfPanel(panel);
  const bySection = section ? sectionOfSetting(section) : undefined;
  if (bySection) return bySection;
  const byPanel = panel ? sectionOfPanel(panel) : undefined;
  if (byPanel) return byPanel;
  const old = get("group") ?? get("tab");
  return old ? editorialSettingsSection(OLD_AREAS[old] ?? old) : undefined;
}

/** The page an address of Editorial settings belongs on (sectionOfQuery), or undefined when it names no section. */
export function pageOfQuery(get: (name: string) => string | null | undefined): EditorialSettingsPageId | undefined {
  const sec = sectionOfQuery(get);
  return sec ? editorialPageOfSection(sec.id) : undefined;
}

/** Every registry section these pages hold, in page order. */
export const editorialRegistrySections = (): SettingsSectionDef[] =>
  EDITORIAL_SETTINGS_SECTIONS.flatMap((x) => x.entries.filter((e) => e.kind === "section").map((e) => settingsSection(e.id)!));

/** The content sections of the registry (what these pages must hold, each once). */
export const contentRegistrySections = () => SETTINGS_SECTIONS.filter((x) => settingsKeptInCalendar(x.category));
