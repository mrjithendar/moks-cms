// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  groupSettingsCategories,
  SETTINGS_CATEGORIES,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  settingsCategoryHref,
  settingsHref,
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

const { SettingsDirectory } = await import("@/components/admin/SettingsDirectory");
const { SettingsHub } = await import("@/components/admin/SettingsHub");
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

describe("data-driven category grouping and pinned settings (lib/settings-areas.ts)", () => {
  it("groups all 11 categories cleanly into the 4 contiguous parent groups and pins frequently used sections", () => {
    const grouped = groupSettingsCategories(SETTINGS_CATEGORIES);
    expect(grouped.map((g) => g.group)).toEqual(SETTINGS_GROUPS.map((g) => g.id));
    expect(grouped.flatMap((g) => g.categories.map((c) => c.id))).toEqual(SETTINGS_CATEGORIES.map((c) => c.id));

    const pinned = SETTINGS_SECTIONS.filter((s) => s.pinned);
    expect(pinned.length).toBeGreaterThanOrEqual(6);
    expect(pinned.map((s) => s.id)).toContain("site");
    expect(pinned.map((s) => s.id)).toContain("email");
    expect(pinned.map((s) => s.id)).toContain("media-storage");
  });
});

describe("SettingsDirectory grouped overview, pinned shortcuts, and search", () => {
  const DIR_CATEGORIES = SETTINGS_CATEGORIES.map((c) => ({
    ...c,
    href: settingsCategoryHref(c.id),
    sections: SETTINGS_SECTIONS.filter((s) => s.category === c.id).map((s) => ({ ...s, href: settingsHref(s.id) })),
  }));

  it("renders Frequently used cards, group jump pills, collapsible groups, and Enter/Escape search", () => {
    act(() => {
      root.render(<SettingsDirectory categories={DIR_CATEGORIES} fields={{}} />);
    });

    expect(container.textContent).toContain("Frequently used");
    expect(container.textContent).toContain("Site & content");
    expect(container.textContent).toContain("People & delivery");
    expect(container.querySelector('a[href="#settings-group-site"]')).not.toBeNull();

    // Collapsing a group updates aria-expanded
    const toggle = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Site & content"))!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    // Search filters results, Enter navigates to top match, Escape clears
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    typeInto(input, "turnstile");
    const results = container.querySelector("[data-settings-search-results]")!;
    expect(results.textContent).toContain("Human verification");
    act(() => {
      container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(push).toHaveBeenCalledWith("/admin/settings/integrations?section=turnstile");

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector("[data-settings-search-results]")).toBeNull();
  });
});

describe("SettingsHub collapsible category groups, quick filter, and sticky header", () => {
  const HUB_CATEGORIES = SETTINGS_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    group: c.group,
    icon: c.icon,
    href: settingsCategoryHref(c.id),
    sections: SETTINGS_SECTIONS.filter((s) => s.category === c.id).map((s) => ({
      id: s.id,
      label: s.label,
      description: s.description,
      href: settingsHref(s.id),
    })),
  }));

  it("renders collapsible groups, sticky header with description, and quick-filter navigation", () => {
    act(() => {
      root.render(
        <SettingsHub categories={HUB_CATEGORIES} category="integrations" section="social">
          <p>Social sign-in form</p>
        </SettingsHub>,
      );
    });

    const sticky = container.querySelector("[data-settings-sticky-header]")!;
    expect(sticky.textContent).toContain("Integrations");
    expect(sticky.textContent).toContain("Google & GitHub sign-in");

    // Collapsing a non-active group toggles aria-expanded
    const deliveryToggle = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent?.includes("People & delivery"))!;
    expect(deliveryToggle.getAttribute("aria-expanded")).toBe("true");
    act(() => deliveryToggle.click());
    expect(deliveryToggle.getAttribute("aria-expanded")).toBe("false");

    // Quick-filter narrows navigation and Enter opens the first match
    const filter = container.querySelector<HTMLInputElement>('input[aria-label="Filter settings navigation"]')!;
    typeInto(filter, "cloudflare cache");
    expect(container.querySelector("nav")?.textContent).toContain("Cache purging"); // System & operations' purge policy
    expect(container.querySelector("nav")?.textContent).toContain("Cloudflare"); // Integrations' zone and token
    act(() => {
      filter.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(push).toHaveBeenCalledWith("/admin/settings/integrations?section=cloudflare");
  });
});

describe("SettingsSections collapsible groups, quick filter, and sticky header", () => {
  const MANY_SECTIONS = [
    { id: "general", label: "General", description: "Core site settings.", group: "Site identity", groupIcon: "settings" as const },
    { id: "branding", label: "Branding", description: "Logos and icons.", group: "Site identity", groupIcon: "settings" as const },
    { id: "theme", label: "Typography", description: "Fonts and colours.", group: "Design", groupIcon: "appearance" as const },
    { id: "header", label: "Header", description: "Header layout.", group: "Layout", groupIcon: "pages" as const },
    { id: "seo", label: "SEO", description: "Metadata and sitemap.", group: "Content", groupIcon: "posts" as const },
    { id: "history", label: "Revision history", description: "Restore earlier versions.", group: "Advanced", groupIcon: "tools" as const },
  ];

  it("collapses groups, filters sections, and renders the sticky header", () => {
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

    const designBtn = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent?.includes("Design"))!;
    expect(designBtn.getAttribute("aria-expanded")).toBe("true");
    act(() => designBtn.click());
    expect(designBtn.getAttribute("aria-expanded")).toBe("false");

    const filterInput = container.querySelector<HTMLInputElement>('input[aria-label="Filter settings sections"]')!;
    typeInto(filterInput, "revision");
    const visibleButtons = [...container.querySelectorAll<HTMLButtonElement>("nav ul button")];
    expect(visibleButtons.map((b) => b.textContent)).toEqual(["Revision history"]);
    act(() => {
      filterInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSelect).toHaveBeenCalledWith("history");
  });
});
