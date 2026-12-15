/**
 * What the ⌘K / Ctrl+K command palette offers before it searches articles and keywords (components/seo/SeoShell.tsx).
 *
 * Since the admin redesign's clean-up (Phase 8) the palette has no page list of its own: its sections are the menu the
 * person sees (lib/admin-menu.ts, the same pages, names and groups, so a page missing from the menu is missing here too)
 * and its settings are the settings sections (lib/settings-areas.ts, each opened at its one home). Before, it kept its
 * own list (`SEO_GROUPS`), which fell behind the menu.
 *
 * Pure and dependency-free beyond those two files, so the browser and the tests both import it.
 */

import { arrangeMenu, type NavItem } from "./admin-menu";
import { SETTINGS_CATEGORIES, SETTINGS_SECTIONS, sectionVisible, settingsHref, type SettingsVisibility } from "./settings-areas";

export type PaletteItem = { label: string; hint: string; href: string; group: string; /** Extra words that find it. */ search?: string };

const CATEGORY_LABEL = new Map(SETTINGS_CATEGORIES.map((c) => [c.id, c.label]));

/** The menu's pages (in menu order, named as the menu names them, the group as the hint), then every settings section. */
export function paletteItems(menuItems: NavItem[], visibility: SettingsVisibility): PaletteItem[] {
  const sections = arrangeMenu(menuItems).groups.flatMap((g) => g.items.map((i) => ({ label: i.title, hint: g.label, href: i.href, group: "Sections" })));
  const settings = SETTINGS_SECTIONS.filter((s) => sectionVisible(s, visibility)).map((s) => ({
    label: `Settings: ${s.label}`,
    hint: CATEGORY_LABEL.get(s.category) ?? "Settings",
    href: settingsHref(s.id),
    group: "Settings",
    search: (s.keywords ?? []).join(" "),
  }));
  return [...sections, ...settings];
}

/** The items whose name, hint or keywords hold the text (case ignored); all of them for no text. */
export function filterPalette(items: PaletteItem[], text: string): PaletteItem[] {
  const needle = text.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((i) => `${i.label} ${i.hint} ${i.search ?? ""}`.toLowerCase().includes(needle));
}
