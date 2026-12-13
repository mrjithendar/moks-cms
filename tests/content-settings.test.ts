import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  areaOfQuery,
  CONTENT_SETTINGS_GROUPS,
  contentSectionAnchor,
  contentSettingsGroup,
  contentSettingsGroupHref,
  DEFAULT_CONTENT_SETTINGS_GROUP,
  groupOfSection,
  LIBRARY_PAGES,
  libraryPageOf,
  sectionsOfGroup,
} from "@/lib/content-settings";
import { SETTINGS_SECTIONS, settingsKeptInCalendar } from "@/lib/settings-areas";

/**
 * Editorial → Settings (D-211): lib/content-settings.ts is the one list of its ten areas. These tests keep it in step
 * with the settings registry (lib/settings-areas.ts), so a content setting can never be left without a place or shown
 * in two.
 */
describe("the editorial settings areas", () => {
  it("are the ten areas of KAN-62, in order", () => {
    expect(CONTENT_SETTINGS_GROUPS.map((g) => g.label)).toEqual([
      "Calendar & connections",
      "Topic discovery",
      "Validation & planning",
      "Research & writing",
      "Images & media",
      "Publishing & approval",
      "Promotion",
      "Reports & history",
      "Content defaults",
      "Library",
    ]);
    for (const g of CONTENT_SETTINGS_GROUPS) expect(g.description.length, g.id).toBeGreaterThan(20);
    expect(new Set(CONTENT_SETTINGS_GROUPS.map((g) => g.id)).size).toBe(CONTENT_SETTINGS_GROUPS.length);
    expect(DEFAULT_CONTENT_SETTINGS_GROUP.id).toBe("calendar");
  });

  it("give every content setting exactly one area", () => {
    const content = SETTINGS_SECTIONS.filter((s) => settingsKeptInCalendar(s.category));
    expect(content.length).toBeGreaterThan(15);
    const placed = CONTENT_SETTINGS_GROUPS.flatMap((g) => sectionsOfGroup(g).map((s) => s.id));
    expect([...placed].sort()).toEqual(content.map((s) => s.id).sort());
    expect(new Set(placed).size).toBe(placed.length);
    // Only Library (record pages) has no sections of its own.
    for (const g of CONTENT_SETTINGS_GROUPS.filter((x) => x.id !== "library" && x.id !== "calendar")) expect(sectionsOfGroup(g).length, g.id).toBeGreaterThan(0);
    expect(sectionsOfGroup(contentSettingsGroup("library")!)).toEqual([]);
  });

  it("find the area of a section, and say where each area and section is", () => {
    expect(groupOfSection("comments")?.id).toBe("content");
    expect(groupOfSection("x-topic-spikes")?.id).toBe("discovery");
    expect(groupOfSection("editorial-publishing")?.id).toBe("publishing");
    expect(groupOfSection("quality-review")?.id).toBe("writing");
    expect(groupOfSection("draft-images")?.id).toBe("media");
    expect(groupOfSection("media-limits")?.id).toBe("media");
    expect(groupOfSection("rag")).toBeUndefined(); // AI & SEO stays in Admin settings
    expect(groupOfSection("nope")).toBeUndefined();
    expect(contentSettingsGroupHref(contentSettingsGroup("planning")!)).toBe("/admin/calendar/settings?group=planning");
    expect(contentSectionAnchor("topic-ranking")).toBe("section-topic-ranking");
    expect(contentSettingsGroup("tab-that-is-not-a-group")).toBeUndefined();
  });

  it("read old group, tab and section addresses as their new area", () => {
    const q = (o: Record<string, string>) => areaOfQuery((k) => o[k]).id;
    expect(q({ group: "generation" })).toBe("writing");
    expect(q({ group: "sources" })).toBe("library");
    expect(q({ tab: "topics" })).toBe("library");
    expect(q({ group: "profiles" })).toBe("library");
    expect(q({ group: "connect" })).toBe("calendar");
    expect(q({ section: "comments" })).toBe("content");
    expect(q({ section: "unknown" })).toBe("calendar");
    expect(q({})).toBe("calendar");
  });

  it("keep the Library's record pages at their addresses, renamed", () => {
    expect(LIBRARY_PAGES.map((p) => [p.label, p.href])).toEqual([
      ["Content sources", "/admin/content/sources"],
      ["Topic categories", "/admin/content/topics"],
      ["Writing & image profiles", "/admin/content/profiles"],
    ]);
    for (const p of LIBRARY_PAGES) {
      const dir = p.href.replace("/admin/", "");
      expect(existsSync(path.resolve(import.meta.dirname, "../src/app/admin/(growth)", dir, "page.tsx")), dir).toBe(true);
    }
    expect(libraryPageOf("/admin/content/topics/abc")?.id).toBe("topics");
    expect(libraryPageOf("/admin/content/analytics")).toBeUndefined();
  });
});
