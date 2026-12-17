import { describe, expect, it } from "vitest";
import {
  calendarPanelAddress,
  calendarSectionHref,
  openPanelsOf,
  panelToggleHref,
  panelsValue,
  promotionViewHref,
  withPanels,
} from "@/lib/editorial/calendar-address-keys";
import { COUNT_LINE, SUMMARY_LABEL, priorityOf } from "@/lib/editorial/workspace";

/**
 * The Calendar's panels (Phase 03, D-342): Plan, Discovery, Review, Results and Promotion were menu sub-items and are
 * now panels of the one Calendar page, opened and closed through the address so a link or a reload keeps them.
 */
describe("which Calendar panels are open", () => {
  it("opens the planner alone when the address names none", () => {
    expect(openPanelsOf({})).toEqual(["planner"]);
  });

  it("follows the panels the address names, in page order, and ignores unknown names", () => {
    expect(openPanelsOf({ panels: "promotion,bogus,review" })).toEqual(["review", "promotion"]);
    expect(openPanelsOf({ panels: "" })).toEqual([]);
  });

  it("opens a panel whose own keys are in the address, so an old link's filter is never hidden", () => {
    expect(openPanelsOf({ panels: "", vshow: "news" })).toEqual(["review"]);
    expect(openPanelsOf({ drun: "r1", pshow: "ideas", rmetric: "clicks" })).toEqual(["planner", "discovery", "results", "promotion"]);
    expect(openPanelsOf({ week: "2027-01-04", panels: "" })).toEqual(["planner"]);
  });

  it("writes the open set in page order", () => {
    expect(panelsValue(["promotion", "planner"])).toBe("planner,promotion");
  });
});

describe("Calendar links keep the panels as they are", () => {
  it("leaves the default set out of the address", () => {
    expect(withPanels({ q: "k8s" })).toEqual({ q: "k8s" });
    expect(withPanels({ q: "k8s", panels: "planner" })).toEqual({ q: "k8s" });
  });

  it("writes any other set, even an empty one, so closing the planner sticks", () => {
    expect(withPanels({ panels: "" })).toEqual({ panels: "" });
    expect(withPanels({ panels: "review" })).toEqual({ panels: "review" });
  });

  it("opens a panel keeping the rest of the address", () => {
    expect(panelToggleHref({ q: "k8s" }, "review", true)).toBe("/admin/calendar?q=k8s&panels=planner%2Creview#review-queue");
  });

  it("closes a panel dropping its own keys, and lands on the closed panel", () => {
    expect(panelToggleHref({ q: "k8s", vshow: "news", panels: "planner,review" }, "review", false)).toBe("/admin/calendar?q=k8s#panel-review");
    expect(panelToggleHref({}, "planner", false)).toBe("/admin/calendar?panels=#panel-planner");
  });

  it("gives a bare address when nothing else is left", () => {
    expect(panelToggleHref({ panels: "" }, "planner", true)).toBe("/admin/calendar#planner");
  });
});

describe("section addresses on the Calendar page", () => {
  it("opens the section's panel and lands on its anchor", () => {
    expect(calendarSectionHref("results", {}, {})).toBe("/admin/calendar?panels=planner%2Cresults#results");
    expect(calendarSectionHref("run", { q: "x" }, { drun: "r9", dperiod: null })).toBe("/admin/calendar?q=x&drun=r9&panels=planner%2Cdiscovery#run");
  });

  it("needs no panels for the planner", () => {
    expect(calendarSectionHref("planner", {}, { week: "2027-01-04" })).toBe("/admin/calendar?week=2027-01-04#planner");
  });

  it("keeps a closed planner closed when it opens another panel", () => {
    expect(calendarSectionHref("promotion", { panels: "" }, { pshow: "ideas" })).toBe("/admin/calendar?panels=promotion&pshow=ideas#promotion");
  });

  it("moves an old sub-page's whole query onto the Calendar", () => {
    expect(calendarPanelAddress({ vshow: "news", vq: "k8s", item: "42" }, "review-queue")).toBe(
      "/admin/calendar?vshow=news&vq=k8s&item=42&panels=planner%2Creview#review-queue",
    );
  });

  it("gives each Promotion view a Calendar address", () => {
    expect(promotionViewHref("ideas")).toBe("/admin/calendar?pshow=ideas&panels=planner%2Cpromotion#promotion");
  });
});

describe("the Calendar's summary and priority", () => {
  it("labels the summary counts as the spec names them, Invalid topics last (KAN-239)", () => {
    expect(COUNT_LINE.map((id) => SUMMARY_LABEL[id])).toEqual(["New", "Valid", "In Progress", "Awaiting Review", "Scheduled", "Published", "Failed", "Invalid topics"]);
  });

  it("bands a ranking score into a priority, and gives none without a score", () => {
    expect(priorityOf(0.9)).toBe("high");
    expect(priorityOf(0.7)).toBe("high");
    expect(priorityOf(0.5)).toBe("medium");
    expect(priorityOf(0.1)).toBe("low");
    expect(priorityOf(null)).toBeNull();
    expect(priorityOf(Number.NaN)).toBeNull();
  });
});
