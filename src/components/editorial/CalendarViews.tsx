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
  { id: "settings", label: "Settings", href: "/admin/calendar/settings" },
] as const;
/**
 * Settings' own tabs (owner, 2026-12-04): the calendar's settings, then the content pages that were under AI & SEO →
 * Content. "Content topics" (the classifier's topics), so it is not mistaken for the Topics tab (topic discovery) above.
 */
export const SETTINGS_TABS = [
  { id: "settings", label: "Content settings", href: "/admin/calendar/settings" },
  { id: "sources", label: "Content sources", href: "/admin/content/sources" },
  { id: "topics", label: "Content topics", href: "/admin/content/topics" },
  { id: "profiles", label: "Profiles & playground", href: "/admin/content/profiles" },
  { id: "analytics", label: "Content analytics", href: "/admin/content/analytics" },
  { id: "keywords", label: "Keywords", href: "/admin/keywords" },
  { id: "recommendations", label: "Recommendations", href: "/admin/recommendations" },
  { id: "audit", label: "Content audit", href: "/admin/content-audit" },
  { id: "links", label: "Internal linking", href: "/admin/links" },
] as const;

export type CalendarPhaseTab = (typeof PHASE_TABS)[number]["id"];
export type CalendarTab = CalendarPhaseTab | (typeof PAGE_TABS)[number]["id"];
export type CalendarSettingsTab = (typeof SETTINGS_TABS)[number]["id"];

/**
 * The editorial calendar's tabs, one row: Scheduled, Unscheduled, Published and All filter the calendar's list;
 * Pipeline (D-155), Topics (D-155), Results (D-156) and Settings (D-159) are their own pages. On the calendar page the
 * phase tabs carry the current filters (`hrefs`) and their counts (`counts`); elsewhere they open the plain calendar.
 * Under Settings, a second row of tabs: `sub` is its current tab.
 */
export function CalendarViews({
  current,
  sub,
  hrefs,
  counts,
}: {
  current: CalendarTab;
  sub?: CalendarSettingsTab;
  hrefs?: Partial<Record<CalendarPhaseTab, string>>;
  counts?: Partial<Record<CalendarPhaseTab, number>>;
}) {
  const main = [...PHASE_TABS.map((t) => ({ ...t, href: hrefs?.[t.id] ?? t.href, count: counts?.[t.id] })), ...PAGE_TABS];
  return (
    <>
      <TabRow label="Editorial calendar views" tabs={main} current={current} dividerBefore="pipeline" className={current === "settings" ? "mb-1" : "mb-4"} />
      {current === "settings" && <TabRow label="Editorial calendar settings" tabs={[...SETTINGS_TABS]} current={sub} variant="secondary" />}
    </>
  );
}

/** A settings section inside the calendar (Settings → Content settings), so its links do not leave the calendar. */
export const calendarSettingsHref = (section: string) => `/admin/calendar/settings?section=${encodeURIComponent(section)}`;
