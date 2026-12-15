/**
 * The pages of the Calendar workspace (D-305). The admin menu has one Calendar item with no sub-items; these are its
 * views, chosen from one select above the page (components/editorial/CalendarViewPicker.tsx). Every page keeps its address
 * (the unified Calendar workspace and its redirects are a later phase of the redesign).
 */
export const CALENDAR_VIEWS = [
  { id: "calendar", label: "Calendar", href: "/admin/calendar" },
  { id: "topics", label: "Topics", href: "/admin/calendar/topics" },
  { id: "discovery", label: "Topic discovery", href: "/admin/calendar/discovery" },
  { id: "pipeline", label: "Pipeline", href: "/admin/calendar/pipeline" },
  { id: "results", label: "Results", href: "/admin/calendar/results" },
  { id: "review", label: "Review queue", href: "/admin/review" },
  { id: "promotion", label: "Promotion", href: "/admin/promotion" },
] as const;

export type CalendarViewId = (typeof CALENDAR_VIEWS)[number]["id"];

/** The view a page is (a draft under the review queue counts as the queue), or null for any other page. */
export function calendarViewOf(pathname: string | null): CalendarViewId | null {
  if (!pathname) return null;
  const path = pathname.replace(/\/+$/, "") || "/";
  for (const v of CALENDAR_VIEWS) {
    if (v.id === "calendar") {
      if (path === v.href) return v.id;
      continue;
    }
    if (path === v.href || path.startsWith(`${v.href}/`)) return v.id;
  }
  return null;
}
