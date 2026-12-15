// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_CATEGORIES,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  settingsCategoryHref,
  settingsHref,
  settingsKeptInCalendar,
  visibleCategories,
} from "@/lib/settings-areas";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let search = "";
const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push, replace, refresh: () => {} }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { WorkspaceLayout } = await import("@/components/editorial/WorkspaceNav");
const { SettingsSections } = await import("@/components/admin/SettingsSections");

let container: HTMLDivElement;
let root: Root;

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (set) set.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  search = "";
  push.mockClear();
  replace.mockClear();
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const ADMIN = SETTINGS_CATEGORIES.filter((c) => !settingsKeptInCalendar(c.id));

describe("Admin settings: its groups and their headings (lib/settings-areas.ts, D-169)", () => {
  it("lists every category of Admin settings once, under the headings in order, the brief's groups included", () => {
    // Each heading's categories are next to each other, and the headings come in SETTINGS_GROUPS order.
    const runs = ADMIN.map((c) => c.group).filter((g, i, a) => a[i - 1] !== g);
    expect(runs).toEqual(SETTINGS_GROUPS.map((g) => g.id));
    expect(ADMIN.map((c) => c.id)).toEqual(["general", "access", "payments", "appearance", "integrations", "email", "ai-seo", "storage", "security", "system", "practice"]);
    expect(ADMIN.map((c) => c.label)).toEqual(["General", "Users & access", "Billing & payments", "Appearance & theme", "Integrations", "Email & notifications", "AI & SEO", "Media & storage", "Security & privacy", "System & operations", "Python practice"]);
    // Every category has a section, and the content categories are the calendar's (never listed here).
    for (const c of ADMIN) expect(SETTINGS_SECTIONS.some((s) => s.category === c.id), c.id).toBe(true);
    expect(visibleCategories({ seoAgent: true }).map((c) => c.id)).toEqual(ADMIN.map((c) => c.id));
    expect(settingsCategoryHref("appearance")).toBe("/admin/settings/appearance");
    expect(settingsHref("appearance")).toBe("/admin/settings/appearance?section=appearance");
    expect(settingsHref("security")).toBe("/admin/settings/security?section=security");
  });
});

describe("the workspace navigation with its search (components/editorial/WorkspaceNav.tsx, D-169)", () => {
  const PARTS = [
    { id: "site", label: "Site & people" },
    { id: "connections", label: "Connections & AI" },
  ];
  const GROUPS = [
    { id: "general", label: "General", icon: "settings" as const, part: "site", href: "/admin/settings/general" },
    { id: "access", label: "Users & access", icon: "users" as const, part: "site", href: "/admin/settings/access" },
    { id: "ai-seo", label: "AI & SEO", icon: "ai" as const, part: "connections", href: "/admin/settings/ai-seo" },
    { id: "integrations", label: "Integrations", icon: "plug" as const, part: "connections", href: "/admin/settings/integrations" },
  ];
  const SECTIONS = [
    { id: "robots", label: "Robots.txt & AI crawlers", href: "#section-robots", heading: "Search engine controls" },
    { id: "verification", label: "Search engine verification", href: "#section-verification", current: true },
    { id: "rag", label: "Hybrid RAG", href: "#section-rag", heading: "ML & retrieval" },
  ];
  const ENTRIES = SETTINGS_SECTIONS.filter((s) => ["general", "access", "ai-seo", "integrations"].includes(s.category)).map((s) => ({ ...s, href: settingsHref(s.id), groupLabel: GROUPS.find((g) => g.id === s.category)!.label }));
  const render = (query = "") =>
    act(() =>
      root.render(
        <WorkspaceLayout label="Admin settings" parts={PARTS} items={GROUPS} current="ai-seo" subs={SECTIONS} unsaved search={{ entries: ENTRIES, fields: { avatars: ["Largest side (px)"] }, initialQuery: query }} footer={<span>Content settings are elsewhere.</span>}>
          <p>Group content</p>
        </WorkspaceLayout>,
      ),
    );
  const list = () => container.querySelector<HTMLDivElement>("[data-workspace-picker]")!;

  it("is one select of the groups by heading and one of the open group's sections, at every width, with no side list (D-305)", () => {
    render();
    const nav = container.querySelector('nav[aria-label="Admin settings"]')!;
    expect(nav).not.toBeNull();
    const [groups, sections] = [...container.querySelectorAll<HTMLSelectElement>("nav select")];
    expect(groups!.value).toBe("ai-seo");
    expect([...groups!.querySelectorAll("optgroup")].map((g) => g.label)).toEqual(["Site & people", "Connections & AI"]);
    expect([...groups!.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["General", "Users & access", "AI & SEO", "Integrations"]);
    expect(sections!.value).toBe("verification");
    expect([...sections!.querySelectorAll("optgroup")].map((g) => g.label)).toEqual(["Search engine controls", "ML & retrieval"]);
    expect([...sections!.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Robots.txt & AI crawlers", "Search engine verification", "Hybrid RAG"]);
    // No row of tabs and no list of links beside the content.
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(nav.querySelectorAll("a").length).toBe(0);
    expect(container.querySelector(".lg\\:block")).toBeNull();
    act(() => {
      groups!.value = "integrations";
      groups!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(push).toHaveBeenCalledWith("/admin/settings/integrations");
    expect(list().textContent).toContain("Content settings are elsewhere.");
    expect(container.textContent).toContain("Group content");
  });

  it("finds a section by its name, keywords or field names across every group; Enter opens the first, Escape clears", () => {
    render();
    const input = list().querySelector<HTMLInputElement>('input[type="search"]')!;
    typeInto(input, "smtp");
    const results = () => [...list().querySelectorAll<HTMLAnchorElement>("ul a")].map((a) => [a.querySelector("span")?.textContent, a.getAttribute("href")]);
    expect(results()).toEqual([["Email delivery", "/admin/settings/integrations?section=email"]]);
    expect(list().textContent).toContain("Integrations"); // the group it is in
    typeInto(input, "largest side");
    expect(results()).toEqual([["Profile pictures", "/admin/settings/access?section=avatars"]]);
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(push).toHaveBeenCalledWith("/admin/settings/access?section=avatars");
    typeInto(input, "zzzz nothing");
    expect(list().textContent).toContain("No setting matches");
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(input.value).toBe("");
    expect(list().querySelector("select")).not.toBeNull();
  });

  it("starts with the search an address asks for (?q=)", () => {
    render("robots");
    // Robots.txt is on AI & SEO's Search engines page (D-317).
    expect([...list().querySelectorAll<HTMLAnchorElement>("ul a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/settings/ai-seo/search-engines?section=robots"]);
  });
});

describe("SettingsSections: one select of the sections and the sticky header (D-305)", () => {
  const MANY_SECTIONS = [
    { id: "general", label: "General", description: "Core site settings.", group: "Site identity", groupIcon: "settings" as const },
    { id: "branding", label: "Branding", description: "Logos and icons.", group: "Site identity", groupIcon: "settings" as const },
    { id: "theme", label: "Typography", description: "Fonts and colours.", group: "Design", groupIcon: "appearance" as const },
    { id: "header", label: "Header", description: "Header layout.", group: "Layout", groupIcon: "pages" as const },
    { id: "seo", label: "SEO", description: "Metadata and sitemap.", group: "Content", groupIcon: "posts" as const },
    { id: "history", label: "Revision history", description: "Restore earlier versions.", group: "Advanced", groupIcon: "tools" as const },
  ];

  it("picks a section from one select, by group, and renders the sticky header", () => {
    const onSelect = vi.fn();
    act(() => {
      root.render(
        <SettingsSections sections={MANY_SECTIONS} current="general" onSelect={onSelect} label="Appearance sections">
          <p>Panel content</p>
        </SettingsSections>,
      );
    });

    const sticky = container.querySelector("[data-settings-sticky-header]")!;
    expect(sticky.textContent).toContain("Site identity");
    expect(sticky.textContent).toContain("General");
    expect(sticky.textContent).toContain("Core site settings.");

    // No side list: no buttons in the navigation, one select with the groups as headings.
    expect(container.querySelectorAll("nav button").length).toBe(0);
    const select = container.querySelector<HTMLSelectElement>("nav select")!;
    expect([...select.querySelectorAll("optgroup")].map((g) => g.label)).toEqual(["Site identity", "Design", "Layout", "Content", "Advanced"]);
    act(() => {
      select.value = "history";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onSelect).toHaveBeenCalledWith("history");
  });
});
