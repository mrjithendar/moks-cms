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
export type CalendarPhaseTab = (typeof PHASE_TABS)[number]["id"];
export type CalendarTab = CalendarPhaseTab | (typeof PAGE_TABS)[number]["id"];

/**
 * The editorial calendar's tabs, one row: Scheduled, Unscheduled, Published and All filter the calendar's list;
 * Pipeline (D-155), Topics (D-155), Results (D-156), SEO (D-164) and Settings (D-159) are their own pages. On the
 * calendar page the phase tabs carry the current filters (`hrefs`) and their counts (`counts`); elsewhere they open
 * the plain calendar. No tab has a second row: Settings (D-166) and SEO (D-168) have a vertical list beside their
 * pages instead (components/editorial/WorkspaceNav.tsx).
 */
export function CalendarViews({ current, hrefs, counts }: { current: CalendarTab; hrefs?: Partial<Record<CalendarPhaseTab, string>>; counts?: Partial<Record<CalendarPhaseTab, number>> }) {
  const main = [...PHASE_TABS.map((t) => ({ ...t, href: hrefs?.[t.id] ?? t.href, count: counts?.[t.id] })), ...PAGE_TABS];
  return <TabRow label="Editorial calendar views" tabs={main} current={current} dividerBefore="pipeline" className="mb-4" />;
}

/** A settings section inside the calendar (Settings → Content settings), so its links do not leave the calendar. */
export const calendarSettingsHref = (section: string) => `/admin/calendar/settings?section=${encodeURIComponent(section)}`;
