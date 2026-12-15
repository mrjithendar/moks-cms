import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Admin redesign (owner's spec, approved 15 Dec 2026): "No horizontal tabs anywhere in Admin. No tabbed menus."
 * Expandable sections, dropdown filters and dialogs take their place. The tabs below were drawn before the redesign;
 * each goes when its page is redone, and is then taken off this list. No other admin page or component may add a tab
 * (role="tab" or role="tablist").
 */
const BEFORE_THE_REDESIGN: Record<string, string> = {
  "src/app/admin/appearance/menus.tsx": "Appearance: the menus being edited",
  "src/app/admin/media/generate/Workspace.tsx": "Media → Generate",
  "src/components/admin/editor/BlockEditor.tsx": "post and page editor: visual or source editing mode",
  "src/components/crewai/LogViewer.tsx": "a run's transcript parts",
  "src/components/news/JobEditor.tsx": "content flow settings",
  "src/components/seo/SettingsForm.tsx": "SEO agent settings sections",
};

/** Not admin: the public Python practice pages (src/app/python-practice). */
const NOT_ADMIN = new Set(["src/components/practice/Workspace.tsx"]);

const ROOT = path.resolve(import.meta.dirname, "..");
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(tsx|ts)$/.test(e.name) ? [path.join(dir, e.name)] : []));
const TAB = /role=\{?["'`]tab(list)?["'`]/;

describe("admin tabs", () => {
  const withTabs = ["src/app/admin", "src/components"]
    .flatMap((d) => walk(path.join(ROOT, d)))
    .filter((f) => TAB.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(ROOT, f).split(path.sep).join("/"))
    .filter((f) => !NOT_ADMIN.has(f));

  it("are not added anywhere new (use expandable sections, a dropdown filter or a dialog)", () => {
    expect(withTabs.filter((f) => !(f in BEFORE_THE_REDESIGN))).toEqual([]);
  });

  it("finds the tab pattern", () => {
    expect(TAB.test('<div role="tablist">')).toBe(true);
    expect(TAB.test('<button role="tab" aria-selected>')).toBe(true);
    expect(TAB.test('<div role="tabpanel">')).toBe(false);
  });
});
