import { describe, expect, it } from "vitest";
import { mergePublishingPart } from "@/components/editorial/EditorialPublishingCard";
import {
  contentRegistrySections,
  EDITORIAL_LINKS,
  EDITORIAL_PANELS,
  EDITORIAL_SETTINGS_PATH,
  EDITORIAL_SETTINGS_SECTIONS,
  editorialPageOfSection,
  editorialSettingsHref,
  editorialSettingsPage,
  entryAnchor,
  FUTURE_EDITORIAL_SETTINGS,
  sectionOfQuery,
  sectionOfSetting,
  SPLIT_SECTIONS,
} from "@/lib/editorial-settings";
import { DEFAULT_EDITORIAL_SETTINGS } from "@/lib/editorial/policy";
import { settingsHref, settingsSection } from "@/lib/settings-areas";

/**
 * Editorial Settings (D-310, admin redesign Phase 6): one page, the brief's sections in its order, every editorial and
 * content setting in exactly one place, and every old address opening the section its settings are in now.
 */
describe("the Editorial Settings page", () => {
  it("has the brief's sections, in its order, with no tabs or second list", () => {
    expect(EDITORIAL_SETTINGS_SECTIONS.map((s) => s.label)).toEqual([
      "General",
      "Content Types",
      "Content Sources",
      "Topic Discovery",
      "Topic Validation",
      "Ranking and Scheduling",
      "Content Writing",
      "Research",
      "Images",
      "Quality Controls",
      "Publishing",
      "Comments",
      "Editorial Notifications",
    ]);
    for (const s of EDITORIAL_SETTINGS_SECTIONS) {
      expect(s.entries.length, s.id).toBeGreaterThan(0);
      expect(s.description.length, s.id).toBeGreaterThan(20);
    }
    expect(EDITORIAL_SETTINGS_PATH).toBe("/admin/calendar/settings");
  });

  it("holds every content setting of the registry exactly once", () => {
    const placed = EDITORIAL_SETTINGS_SECTIONS.flatMap((s) => s.entries.filter((e) => e.kind === "section").map((e) => e.id));
    expect(new Set(placed).size).toBe(placed.length);
    for (const id of placed) expect(settingsSection(id), id).toBeTruthy();
    const split = new Set(Object.keys(SPLIT_SECTIONS));
    const needed = contentRegistrySections()
      .map((s) => s.id)
      .filter((id) => !split.has(id));
    expect([...placed].sort()).toEqual([...needed].sort());
    // A split section is drawn as its panels, each once, and never also whole.
    const panels = EDITORIAL_SETTINGS_SECTIONS.flatMap((s) => s.entries.filter((e) => e.kind === "panel").map((e) => e.id));
    expect(new Set(panels).size).toBe(panels.length);
    for (const [id, parts] of Object.entries(SPLIT_SECTIONS)) {
      expect(placed, id).not.toContain(id);
      for (const p of parts) expect(panels, p).toContain(p);
    }
    for (const p of Object.keys(EDITORIAL_PANELS)) expect(panels, p).toContain(p);
  });

  it("leaves credentials, notification channels and infrastructure in Administration", () => {
    const placed = EDITORIAL_SETTINGS_SECTIONS.flatMap((s) => s.entries.filter((e) => e.kind === "section").map((e) => settingsSection(e.id)!));
    for (const s of placed) expect(["editorial", "content"], s.id).toContain(s.category);
    for (const id of ["llm", "x-api", "dataforseo", "search-console", "email-provider", "lab", "litellm"]) expect(placed.map((s) => s.id), id).not.toContain(id);
  });

  it("puts slots and limits in Ranking and Scheduling and the policy in Publishing", () => {
    const of = (panel: string) => EDITORIAL_SETTINGS_SECTIONS.find((s) => s.entries.some((e) => e.kind === "panel" && e.id === panel))?.id;
    expect(of("publishing-schedule")).toBe("ranking-scheduling");
    expect(of("publishing-policy")).toBe("publishing");
    expect(of("time-zone")).toBe("general");
    expect(sectionOfSetting("comments")?.id).toBe("comments");
    expect(sectionOfSetting("stuck-alerts")?.id).toBe("notifications");
    expect(sectionOfSetting("editorial-publishing")?.id).toBe("publishing");
  });

  it("opens the section an address names, old addresses included", () => {
    const q = (s: string) => {
      const p = new URLSearchParams(s);
      return sectionOfQuery((k) => p.get(k))?.id;
    };
    expect(q("")).toBeUndefined();
    expect(q("open=images")).toBe("images");
    expect(q("section=topic-ranking")).toBe("ranking-scheduling");
    expect(q("section=comments&ok=Saved")).toBe("comments");
    expect(q("group=calendar&connected=1")).toBe("general");
    expect(q("group=discovery")).toBe("topic-discovery");
    expect(q("group=planning")).toBe("ranking-scheduling");
    expect(q("group=generation")).toBe("content-writing");
    expect(q("group=media")).toBe("images");
    expect(q("group=library")).toBe("content-sources");
    expect(q("tab=sources")).toBe("content-sources");
    expect(q("group=reports")).toBe("notifications");
    expect(q("group=nothing")).toBeUndefined();
    // Every form's saved-message address (settingsHref) lands on the page (D-319) and section that hold it.
    for (const s of contentRegistrySections()) {
      const href = settingsHref(s.id);
      const sec = EDITORIAL_SETTINGS_SECTIONS.find((x) => x.id === q(href.split("?")[1]!.split("#")[0]!));
      expect(sec, s.id).toBeTruthy();
      expect(href.split("?")[0], s.id).toBe(editorialSettingsPage(editorialPageOfSection(sec!.id)).path);
    }
    // The publishing form's two halves are on two pages: its saved message goes to the half it was saved from.
    expect(q("section=editorial-publishing&panel=publishing-schedule")).toBe("ranking-scheduling");
    expect(q("section=editorial-publishing&panel=publishing-policy")).toBe("publishing");
    expect(q("section=editorial-publishing")).toBe("publishing");
  });

  it("links and anchors stay where they were", () => {
    expect(entryAnchor({ kind: "section", id: "comments" })).toBe("section-comments");
    // Since D-319 a section's address is on the page that holds it (an anchor alone cannot be redirected).
    expect(editorialSettingsHref("images")).toBe("/admin/calendar/settings/writing?open=images#editorial-settings-images");
    expect(editorialSettingsHref("general")).toBe("/admin/calendar/settings?open=general#editorial-settings-general");
    expect(Object.values(EDITORIAL_LINKS)).toEqual(["/admin/content/sources", "/admin/content/topics", "/admin/content/profiles"]);
    expect(FUTURE_EDITORIAL_SETTINGS.map((f) => f.section)).toContain("Diagrams");
  });
});

describe("saving half of the publishing form", () => {
  const saved = { ...DEFAULT_EDITORIAL_SETTINGS, policy: "approval" as const, requireApproval: true, times: ["09:00"], limits: { perDay: 2, perWeek: 8, minGapMinutes: 60 } };

  it("keeps the other half as saved", () => {
    const schedule = mergePublishingPart(saved, "schedule", { ...saved, policy: "auto", requireApproval: false, times: ["10:00", "18:00"], limits: { perDay: 3, perWeek: 10, minGapMinutes: 90 } });
    expect(schedule.policy).toBe("approval");
    expect(schedule.requireApproval).toBe(true);
    expect(schedule.times).toEqual(["10:00", "18:00"]);
    expect(schedule.limits).toEqual({ perDay: 3, perWeek: 10, minGapMinutes: 90 });

    const policy = mergePublishingPart(saved, "policy", { ...saved, policy: "drafts", paused: true, times: ["23:00"] });
    expect(policy.policy).toBe("drafts");
    expect(policy.paused).toBe(true);
    expect(policy.times).toEqual(["09:00"]);
    expect(policy.limits).toEqual(saved.limits);
  });
});
