import { TabRow } from "./TabRow";

/** The phase tabs filter the calendar page's list (?phase=); Scheduled is the page's landing tab, so it has no parameter. */
const PHASE_TABS = [
  { id: "scheduled", label: "Scheduled", href: "/admin/calendar" },
  { id: "unscheduled", label: "Unscheduled", href: "/admin/calendar?phase=unscheduled" },
  { id: "published", label: "Published", href: "/admin/calendar?phase=published" },
  { id: "all", label: "All", href: "/admin/calendar?phase=all" },
] as const;
const PAGE_TABS = [
  { id: "pipeline", label: "Pipeline", href: "/admin/calendar/pipeline" },
  { id: "topics", label: "Topics", href: "/admin/calendar/topics" },
  { id: "results", label: "Results", href: "/admin/calendar/results" },
  { id: "seo", label: "SEO", href: "/admin/keywords" },
  { id: "settings", label: "Settings", href: "/admin/calendar/settings" },
] as const;
/**
 * SEO's own tabs (D-164): the keyword and content tools that were under AI & SEO → Content, then (D-159) under
 * Settings. They are where content is planned from, not settings, so they have a tab of their own; the menu lists them
 * under Editorial calendar → Keywords and → SEO tools.
 */
export const SEO_TABS = [
  { id: "keywords", label: "Keywords", href: "/admin/keywords" },
  { id: "recommendations", label: "Recommendations", href: "/admin/recommendations" },
  { id: "audit", label: "Content audit", href: "/admin/content-audit" },
  { id: "links", label: "Internal linking", href: "/admin/links" },
  { id: "analytics", label: "Content analytics", href: "/admin/content/analytics" },
] as const;
/**
 * Settings' own tabs (owner, 2026-12-04): every content setting (Content settings, the only home of the Editorial
 * calendar and Content & publishing settings since D-164), then what content flows write from. "Content topics" (the
 * classifier's topics), so it is not mistaken for the Topics tab (topic discovery) above.
 */
export const SETTINGS_TABS = [
  { id: "settings", label: "Content settings", href: "/admin/calendar/settings" },
  { id: "sources", label: "Content sources", href: "/admin/content/sources" },
  { id: "topics", label: "Content topics", href: "/admin/content/topics" },
  { id: "profiles", label: "Profiles & playground", href: "/admin/content/profiles" },
] as const;

export type CalendarPhaseTab = (typeof PHASE_TABS)[number]["id"];
export type CalendarTab = CalendarPhaseTab | (typeof PAGE_TABS)[number]["id"];
export type CalendarSeoTab = (typeof SEO_TABS)[number]["id"];
export type CalendarSettingsTab = (typeof SETTINGS_TABS)[number]["id"];

/**
 * The editorial calendar's tabs, one row: Scheduled, Unscheduled, Published and All filter the calendar's list;
 * Pipeline (D-155), Topics (D-155), Results (D-156), SEO (D-164) and Settings (D-159) are their own pages. On the
 * calendar page the phase tabs carry the current filters (`hrefs`) and their counts (`counts`); elsewhere they open
 * the plain calendar. Under SEO and Settings, a second row of tabs: `sub` is its current tab.
 */
export function CalendarViews(
  props:
    | { current: Exclude<CalendarTab, "seo" | "settings">; sub?: undefined; hrefs?: Partial<Record<CalendarPhaseTab, string>>; counts?: Partial<Record<CalendarPhaseTab, number>> }
    | { current: "seo"; sub: CalendarSeoTab; hrefs?: undefined; counts?: undefined }
    | { current: "settings"; sub: CalendarSettingsTab; hrefs?: undefined; counts?: undefined },
) {
  const { current, sub, hrefs, counts } = props;
  const main = [...PHASE_TABS.map((t) => ({ ...t, href: hrefs?.[t.id] ?? t.href, count: counts?.[t.id] })), ...PAGE_TABS];
  const second = current === "seo" ? { label: "Editorial calendar SEO", tabs: SEO_TABS } : current === "settings" ? { label: "Editorial calendar settings", tabs: SETTINGS_TABS } : null;
  return (
    <>
      <TabRow label="Editorial calendar views" tabs={main} current={current} dividerBefore="pipeline" className={second ? "mb-1" : "mb-4"} />
      {second && <TabRow label={second.label} tabs={[...second.tabs]} current={sub} variant="secondary" />}
    </>
  );
}

/** A settings section inside the calendar (Settings → Content settings), so its links do not leave the calendar. */
export const calendarSettingsHref = (section: string) => `/admin/calendar/settings?section=${encodeURIComponent(section)}`;
