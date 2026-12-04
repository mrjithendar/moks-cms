import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONTENT_SETTINGS_GROUPS,
  CONTENT_SETTINGS_PARTS,
  contentSectionAnchor,
  contentSettingsGroup,
  contentSettingsGroupHref,
  DEFAULT_CONTENT_SETTINGS_GROUP,
  groupOfSection,
  sectionsOfGroup,
} from "@/lib/content-settings";
import { SETTINGS_SECTIONS, SETTINGS_SUBGROUPS, settingsKeptInCalendar } from "@/lib/settings-areas";

/**
 * Editorial calendar → Settings (D-166): lib/content-settings.ts is the one list of its groups. These tests keep it in
 * step with the settings registry (lib/settings-areas.ts), so a content setting can never be left without a place or
 * shown in two.
 */
describe("the content settings groups", () => {
  it("are the ten groups of the brief, in order, under two headings", () => {
    expect(CONTENT_SETTINGS_GROUPS.map((g) => g.label)).toEqual([
      "Topic discovery",
      "Editorial planning",
      "Article generation",
      "Publishing & scheduling",
      "Promotion",
      "Reports & history",
      "Content & publishing",
      "Content sources",
      "Content topics",
      "Profiles & playground",
    ]);
    const parts = new Set(CONTENT_SETTINGS_PARTS.map((p) => p.id));
    for (const g of CONTENT_SETTINGS_GROUPS) {
      expect(parts.has(g.part), g.id).toBe(true);
      expect(g.description.length, g.id).toBeGreaterThan(20);
    }
    expect(new Set(CONTENT_SETTINGS_GROUPS.map((g) => g.id)).size).toBe(CONTENT_SETTINGS_GROUPS.length);
    expect(DEFAULT_CONTENT_SETTINGS_GROUP.id).toBe("discovery");
  });

  it("give every content setting exactly one group, and every editorial heading a group", () => {
    const content = SETTINGS_SECTIONS.filter((s) => settingsKeptInCalendar(s.category));
    expect(content.length).toBeGreaterThan(15);
    const placed = CONTENT_SETTINGS_GROUPS.flatMap((g) => sectionsOfGroup(g).map((s) => s.id));
    expect([...placed].sort()).toEqual(content.map((s) => s.id).sort());
    expect(new Set(placed).size).toBe(placed.length);
    for (const sub of SETTINGS_SUBGROUPS.editorial) expect(contentSettingsGroup(sub.id)?.label, sub.id).toBe(sub.label);
    // An editorial section without a heading would have no group: the registry gives every one a heading.
    for (const s of content.filter((x) => x.category === "editorial")) expect(s.subgroup, s.id).toBeTruthy();
  });

  it("find the group of a section, and say where each group and section is", () => {
    expect(groupOfSection("comments")?.id).toBe("content");
    expect(groupOfSection("x-topic-spikes")?.id).toBe("discovery");
    expect(groupOfSection("editorial-publishing")?.id).toBe("publishing");
    expect(groupOfSection("rag")).toBeUndefined(); // AI & SEO stays in Settings
    expect(groupOfSection("nope")).toBeUndefined();
    expect(contentSettingsGroupHref(contentSettingsGroup("planning")!)).toBe("/admin/calendar/settings?group=planning");
    expect(contentSectionAnchor("topic-ranking")).toBe("section-topic-ranking");
    expect(contentSettingsGroup("tab-that-is-not-a-group")).toBeUndefined();
    // The groups that are pages of their own keep their addresses, and those pages exist.
    const pages = CONTENT_SETTINGS_GROUPS.filter((g) => g.source.kind === "page");
    expect(pages.map(contentSettingsGroupHref)).toEqual(["/admin/content/sources", "/admin/content/topics", "/admin/content/profiles"]);
    for (const g of pages) {
      const dir = contentSettingsGroupHref(g).replace("/admin/", "");
      expect(existsSync(path.resolve(import.meta.dirname, "../src/app/admin/(growth)", dir, "page.tsx")), dir).toBe(true);
      expect(sectionsOfGroup(g)).toEqual([]);
    }
  });
});
