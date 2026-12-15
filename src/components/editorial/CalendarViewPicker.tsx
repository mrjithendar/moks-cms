"use client";

import { usePathname } from "next/navigation";
import { PagePicker } from "@/components/admin/PagePicker";
import { calendarViewOf, CALENDAR_VIEWS } from "@/lib/calendar-views";

/**
 * The Calendar's views as one select above the page (D-305): the menu has one Calendar item with no sub-items, so its
 * topics, discovery, pipeline, results, review queue and promotion pages are chosen here. Drawn only on those pages
 * (not on Editorial settings, which is its own menu item, or the calendar connection pages).
 */
export function CalendarViewPicker() {
  const pathname = usePathname();
  const current = calendarViewOf(pathname);
  if (!current) return null;
  return <PagePicker label="Calendar view" options={CALENDAR_VIEWS} current={current} />;
}
