import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

let pathname = "/admin/calendar";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => pathname }));

const { CALENDAR_VIEWS, calendarViewOf } = await import("@/lib/calendar-views");
const { CalendarViewPicker } = await import("@/components/editorial/CalendarViewPicker");

/** The Calendar's pages, reached from one select now that the menu's Calendar item has no sub-items (D-305). */
describe("Calendar views (D-305)", () => {
  it("knows which view a page is, and none for settings, the connection pages or anything else", () => {
    expect(calendarViewOf("/admin/calendar")).toBe("calendar");
    expect(calendarViewOf("/admin/calendar/")).toBe("calendar");
    expect(calendarViewOf("/admin/calendar/topics")).toBe("topics");
    expect(calendarViewOf("/admin/calendar/discovery")).toBe("discovery");
    expect(calendarViewOf("/admin/calendar/pipeline")).toBe("pipeline");
    expect(calendarViewOf("/admin/calendar/results")).toBe("results");
    expect(calendarViewOf("/admin/review")).toBe("review");
    expect(calendarViewOf("/admin/review/123")).toBe("review");
    expect(calendarViewOf("/admin/promotion")).toBe("promotion");
    for (const other of ["/admin/calendar/settings", "/admin/calendar/connect", "/admin/calendar/connect/google", "/admin/reviews", "/admin/posts", null]) expect(calendarViewOf(other), String(other)).toBeNull();
  });

  it("draws one select of every view, the open one chosen, each option carrying its address; nothing elsewhere", () => {
    pathname = "/admin/calendar/pipeline";
    const html = renderToStaticMarkup(<CalendarViewPicker />);
    expect(html).toContain('<nav aria-label="Calendar view"');
    expect([...html.matchAll(/<option ([^>]*)>([^<]+)<\/option>/g)].map((m) => [m[2], m[1]!.match(/data-href="([^"]+)"/)![1]])).toEqual(CALENDAR_VIEWS.map((v) => [v.label, v.href]));
    expect(html).toMatch(/<option value="pipeline"[^>]*selected=""[^>]*>Pipeline<\/option>/);
    expect(html).not.toContain("<a ");
    pathname = "/admin/calendar/settings";
    expect(renderToStaticMarkup(<CalendarViewPicker />)).toBe("");
  });
});
