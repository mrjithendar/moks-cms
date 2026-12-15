import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Admin redesign (owner's spec, approved 15 Dec 2026): "No horizontal tabs anywhere in Admin. No tabbed menus."
 * Expandable sections, dropdown filters, a select or one toggle take their place. The last tabs drawn before the
 * redesign (Appearance's menus, the editor's Visual/Markdown switch, a run transcript's parts, a content flow's
 * settings, the SEO agent settings' areas) went in D-332, so no admin page or component may draw a tab
 * (role="tab" or role="tablist").
 */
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

  it("are drawn nowhere (use expandable sections, a dropdown filter, a select or one toggle)", () => {
    expect(withTabs).toEqual([]);
  });

  it("finds the tab pattern", () => {
    expect(TAB.test('<div role="tablist">')).toBe(true);
    expect(TAB.test('<button role="tab" aria-selected>')).toBe(true);
    expect(TAB.test('<div role="tabpanel">')).toBe(false);
  });
});
