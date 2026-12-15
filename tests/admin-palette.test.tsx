// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavItem } from "@/lib/admin-menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/backlinks", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { AdminMenuProvider } = await import("@/components/admin/AdminMenuContext");
const { SeoShell } = await import("@/components/seo/SeoShell");
const { arrangeMenu } = await import("@/lib/admin-menu");
const { filterPalette, paletteItems } = await import("@/lib/admin-palette");
const { SETTINGS_SECTIONS, settingsHref } = await import("@/lib/settings-areas");

// A sample of what app/admin/layout.tsx lists for an admin with the SEO agent set up.
const ITEMS: NavItem[] = [
  { href: "/admin", label: "Dashboard", section: "Overview" },
  { href: "/admin/calendar", label: "Editorial calendar", badge: 3, section: "Editorial" },
  { href: "/admin/posts", label: "Posts", section: "Editorial" },
  { href: "/admin/calendar/settings", label: "Editorial settings", section: "Editorial" },
  { href: "/admin/keywords", label: "Keywords", section: "SEO" },
  { href: "/admin/technical", label: "Technical health", section: "SEO" },
  { href: "/admin/redirects", label: "Redirects", section: "SEO" },
  { href: "/admin/payments", label: "Payments", section: "Administration" },
  { href: "/admin/settings/integrations", label: "Integrations settings", section: "Settings" },
];

describe("the ⌘K palette's own items (lib/admin-palette.ts)", () => {
  it("offers exactly the menu's pages, by the menu's names, with the group as the hint", () => {
    const sections = paletteItems(ITEMS, { seoAgent: true }).filter((i) => i.group === "Sections");
    const menu = arrangeMenu(ITEMS).groups.flatMap((g) => g.items.map((i) => ({ label: i.title, hint: g.label, href: i.href })));
    expect(sections.map(({ label, hint, href }) => ({ label, hint, href }))).toEqual(menu);
    expect(sections.find((i) => i.href === "/admin/technical")).toMatchObject({ label: "Site audit", hint: "SEO intelligence" });
    expect(sections.find((i) => i.href === "/admin/calendar")).toMatchObject({ label: "Calendar", hint: "Editorial" });
  });

  it("has no page list of its own: pages that are not in the menu (old views, a module not set up) are not offered", () => {
    const hrefs = paletteItems(ITEMS, { seoAgent: true }).map((i) => i.href);
    for (const old of ["/admin/calendar/topics", "/admin/calendar/pipeline", "/admin/analytics"]) expect(hrefs).not.toContain(old);
    const noSeo = paletteItems(ITEMS.filter((i) => i.section !== "SEO"), { seoAgent: false });
    expect(noSeo.map((i) => i.href)).not.toContain("/admin/keywords");
  });

  it("offers every visible settings section at its one home, found by its keywords too", () => {
    const all = paletteItems([], { seoAgent: true }).filter((i) => i.group === "Settings");
    expect(all).toHaveLength(SETTINGS_SECTIONS.length);
    for (const s of SETTINGS_SECTIONS) expect(all.map((i) => i.href)).toContain(settingsHref(s.id));
    const hidden = SETTINGS_SECTIONS.filter((s) => s.module === "seo-agent");
    expect(paletteItems([], { seoAgent: false }).filter((i) => i.group === "Settings")).toHaveLength(SETTINGS_SECTIONS.length - hidden.length);

    const site = filterPalette(all, "tagline");
    expect(site.map((i) => i.href)).toContain(settingsHref("site"));
    expect(filterPalette(all, "")).toBe(all);
  });
});

describe("the palette on an admin page (components/seo/SeoShell.tsx)", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("opens with Ctrl+K and lists the menu given by the admin layout", () => {
    act(() =>
      root.render(
        <AdminMenuProvider items={ITEMS} seoAgent>
          <SeoShell>
            <p>page</p>
          </SeoShell>
        </AdminMenuProvider>,
      ),
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true })));
    const options = [...container.querySelectorAll('[role="dialog"] li')].map((li) => li.textContent ?? "");
    expect(options[0]).toContain("Dashboard");
    expect(options.some((o) => o.startsWith("Site audit"))).toBe(true);
    expect(options.some((o) => o.startsWith("Payments"))).toBe(true);
    expect(options.some((o) => o.includes("Review queue"))).toBe(false);
  });
});
