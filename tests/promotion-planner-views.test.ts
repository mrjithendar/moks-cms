import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/admin/promotion",
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `redirect:${to}` });
  },
  notFound: () => {},
}));

const read = (f: string) => readFileSync(path.resolve(import.meta.dirname, "..", f), "utf8");
const env = { ...process.env };

describe("Promotion's views, chosen in the Calendar's Promotion panel (Phase 03, D-342)", () => {
  const P = "panels=planner%2Cpromotion#promotion";
  it("lists the views in order with their labels and addresses", async () => {
    const { PROMOTION_VIEWS, promotionViewHref, isPromotionView } = await import("@/lib/editorial/calendar-address-keys");
    expect(PROMOTION_VIEWS.map(([v, l]) => [v, l, promotionViewHref(v)])).toEqual([
      ["strategies", "Strategies", `/admin/calendar?pshow=strategies&${P}`],
      ["drafts", "Posts to review", `/admin/calendar?pshow=drafts&${P}`],
      ["opportunities", "Opportunities", `/admin/calendar?pshow=opportunities&${P}`],
      ["posted", "Posted", `/admin/calendar?pshow=posted&${P}`],
      ["ideas", "Content ideas", `/admin/calendar?pshow=ideas&${P}`],
    ]);
    expect(isPromotionView("drafts")).toBe(true);
    expect(isPromotionView("settings")).toBe(false);
    expect(isPromotionView(undefined)).toBe(false);
  });

  it("sends the old addresses to the right view", async () => {
    const { promotionAddress } = await import("@/lib/editorial/legacy-calendar-addresses");
    expect(promotionAddress({ tab: "drafts" })).toBe(`/admin/calendar?pshow=drafts&${P}`);
    expect(promotionAddress({ tab: "opportunities", status: "dismissed" })).toBe(`/admin/calendar?pshow=opportunities&pstatus=dismissed&${P}`);
    expect(promotionAddress({ tab: "ideas", show: "sent" })).toBe(`/admin/calendar?pshow=ideas&pideas=sent&${P}`);
    // `show` naming a view (the drop-down's word) opens it; one naming nothing known is Strategies.
    expect(promotionAddress({ show: "posted" })).toBe(`/admin/calendar?pshow=posted&${P}`);
    expect(promotionAddress({ show: "<script>" })).toBe(`/admin/calendar?pshow=strategies&${P}`);
    expect(promotionAddress({ status: "dismissed", pshow: "opportunities" })).toBe(`/admin/calendar?pshow=opportunities&pstatus=dismissed&${P}`);
    expect(promotionAddress({ tab: "nope" })).toBe(`/admin/calendar?pshow=strategies&${P}`);
  });

  describe("the panel", () => {
    beforeEach(async () => {
      await freshDb();
      process.env.SEO_ORCHESTRATOR = "legacy";
    });
    afterEach(() => {
      setDbForTests(undefined);
      process.env = { ...env };
    });
    type Page = (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const calendar = async () => (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const promotion = async () => (await import("@/app/admin/(growth)/promotion/page")).default as unknown as Page;

    it("chooses the view with a Show drop-down, and stacks the strategies in one column", async () => {
      const Calendar = await calendar();
      const panel = (html: string) => html.slice(html.indexOf('id="panel-promotion"'));
      const plain = panel(renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ panels: "promotion" }) })));
      expect(plain).toContain('aria-label="Promotion view"');
      expect(plain).toMatch(/<option value="strategies" data-href="[^"]*" selected="">Strategies<\/option>/);
      expect(plain).not.toContain("lg:grid-cols-2");
      expect(plain).not.toContain('role="tab"');
      const drafts = panel(renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ pshow: "drafts" }) })));
      expect(drafts).toMatch(/<option value="drafts" data-href="[^"]*" selected="">Posts to review<\/option>/);
      const ideas = panel(renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ pshow: "ideas", pideas: "dismissed" }) })));
      expect(ideas).toMatch(/<a class="underline font-semibold text-fg" aria-current="true" href="\/admin\/calendar\?panels=planner%2Cpromotion&amp;pshow=ideas&amp;pideas=dismissed#promotion">dismissed<\/a>/);
      const bogus = panel(renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ pshow: "bogus" }) })));
      expect(bogus).toMatch(/<option value="strategies" data-href="[^"]*" selected="">Strategies<\/option>/);
    });

    it("moves an old address to its view on the Calendar", async () => {
      const Promotion = await promotion();
      await expect(Promotion({ searchParams: Promise.resolve({ show: "drafts" }) })).rejects.toMatchObject({ digest: `redirect:/admin/calendar?pshow=drafts&${P}` });
      await expect(Promotion({ searchParams: Promise.resolve({ pshow: "posted" }) })).rejects.toMatchObject({ digest: `redirect:/admin/calendar?pshow=posted&${P}` });
    });
  });

  it("has no side-by-side boxes in the section's source", () => {
    const src = read("src/components/editorial/workspace/PromotionSection.tsx");
    expect(src).not.toMatch(/grid-cols-2|md:grid-cols|lg:grid-cols/);
    expect(src).not.toContain("<select");
  });
});

describe("the planner (2026-12-15)", () => {
  it("titles a week as short as reads clearly, and marks weekends and past days", async () => {
    const { plannerRange, weekTitle } = await import("@/lib/editorial/planner-range");
    expect(weekTitle("2026-12-14", "2026-12-20")).toBe("14–20 Dec 2026");
    expect(weekTitle("2026-11-30", "2026-12-06")).toBe("30 Nov – 6 Dec 2026");
    expect(weekTitle("2026-12-28", "2027-01-03")).toBe("28 Dec 2026 – 3 Jan 2027");
    const week = plannerRange("2026-12-16", "week", "2026-12-16");
    expect(week.days.map((d) => [d.weekday, !!d.weekend, !!d.past, d.today])).toEqual([
      ["Mon", false, true, false],
      ["Tue", false, true, false],
      ["Wed", false, false, true],
      ["Thu", false, false, false],
      ["Fri", false, false, false],
      ["Sat", true, false, false],
      ["Sun", true, false, false],
    ]);
    expect(week.title).toBe("14–20 Dec 2026");
    const month = plannerRange("2026-12-16", "month", "2026-12-16");
    expect(month.title).toBe("December 2026");
    expect(month.days[0]!.date).toBe("2026-11-30");
    expect(month.days[0]!.outside).toBe(true);
  });

  it("draws a toolbar with one Week | Month toggle, counts, today, weekends, compact chips and a Move fallback", async () => {
    const { WeeklyPlanner } = await import("@/components/editorial/workspace/WeeklyPlanner");
    const { plannerRange } = await import("@/lib/editorial/planner-range");
    const r = plannerRange("2026-12-16", "week", "2026-12-16");
    const item = (key: string, date: string, time: string | null, movable: boolean) => ({ key, calendarId: key.slice(2), title: `Item ${key}`, date, time, label: "Planned", tone: "info" as const, movable, href: `/admin/calendar?open=${key}` });
    const html = renderToStaticMarkup(
      createElement(WeeklyPlanner, {
        view: "week",
        days: r.days,
        items: [item("c:late", "2026-12-17", "18:00", true), item("c:early", "2026-12-17", "09:30", false)],
        title: r.title,
        query: "",
        prev: r.prev,
        next: r.next,
        today: "2026-12-16",
        timeZone: "Asia/Kolkata",
        rules: "No publication limits are set.",
      }),
    );
    expect(html).toContain('<h2 id="planner-h" class="text-lg font-semibold text-fg">14–20 Dec 2026</h2>');
    expect(html).toContain("2 items this week");
    expect(html).toMatch(/<div role="group" aria-label="View"[^>]*>/);
    expect(html).toMatch(/<button type="button" aria-pressed="true"[^>]*>Week<\/button>/);
    expect(html).toMatch(/<button type="button" aria-pressed="false"[^>]*>Month<\/button>/);
    expect(html).not.toContain("<select");
    expect(html).toContain('aria-label="Previous week"');
    expect(html).toContain('aria-label="Next week"');
    expect(html).toContain('aria-label="Wed 16 Dec, today"');
    expect(html).toContain('aria-label="Thu 17 Dec, 2 items"');
    expect(html).toMatch(/aria-label="Sat 19 Dec"[^>]*class="[^"]*bg-surface-muted/);
    // Earliest first; only the movable one has Move; an empty future day has a hint; no day has a "+" (D-330).
    expect(html.indexOf("Item c:early")).toBeLessThan(html.indexOf("Item c:late"));
    expect(html).toContain('aria-label="Move “Item c:late” to another day"');
    expect(html).not.toContain('aria-label="Move “Item c:early” to another day"');
    expect(html).toContain("Nothing planned");
    expect(html).not.toContain("Add a topic on");
    expect(html).toMatch(/whitespace-nowrap[^"]*"[^>]*>Today</);
    expect(html).toContain("border-l-info");
  });
});
