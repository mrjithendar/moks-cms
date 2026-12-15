// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/admin", useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => { delete rest.prefetch; return <a href={href} {...rest}>{children}</a>; } }));

const { FilterFold } = await import("@/components/admin/FilterFold");
const { RowActions } = await import("@/components/admin/RowActions");
const { SaveBar } = await import("@/components/admin/SaveBar");
const { AdminHeader } = await import("@/components/admin/ui");
const { RunFlowButton } = await import("@/components/crewai/RunFlowButton");

/**
 * UI plan phase 1b (D-332): what opened on top opens in place, filters fold on a phone, long settings forms keep a save
 * bar in view, a row's actions fold into More on a phone, and a page header keeps its details under "How this works".
 */
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = (node: ReactNode) => act(() => root.render(node));
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name))!;

describe("FilterFold", () => {
  it("counts the filters in use, folds the bar on a phone and lists each filter as a chip that removes it", () => {
    render(
      <FilterFold clearHref="/admin/posts" active={[{ label: "Section: News", href: "/admin/posts?q=x" }, { label: "Contains “x”", href: "/admin/posts?collection=news" }]}>
        <form aria-label="Filter posts" />
      </FilterFold>,
    );
    const toggle = button("Filters");
    expect(toggle.textContent).toContain("2 active");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const bar = container.querySelector(`#${CSS.escape(toggle.getAttribute("aria-controls")!)}`)!;
    expect(bar.className).toContain("max-sm:hidden");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(bar.className).not.toContain("max-sm:hidden");
    const chips = [...container.querySelectorAll<HTMLAnchorElement>('[aria-label="Active filters"] a')];
    expect(chips.map((a) => a.getAttribute("href"))).toEqual(["/admin/posts?q=x", "/admin/posts?collection=news", "/admin/posts"]);
    expect(chips[0]!.className).toContain("min-h-10");
  });
});

describe("RowActions", () => {
  it("folds three or more actions into one More button on a phone, opened in place", () => {
    const duplicate = vi.fn();
    render(<RowActions name="Hello" actions={[{ label: "Edit", href: "/admin/posts/1" }, { label: "Preview ↗", onClick: () => {} }, { label: "Duplicate", onClick: duplicate }, { label: "Trash", danger: true, onClick: () => {} }]} />);
    const more = button("More actions for Hello");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    act(() => more.click());
    const list = container.querySelector('[role="group"][aria-label="Actions for Hello"]')!;
    expect([...list.children].map((c) => c.textContent)).toEqual(["Edit", "Preview ↗", "Duplicate", "Trash"]);
    expect(list.children[1]!.className).toContain("min-h-11");
    act(() => (list.children[2] as HTMLButtonElement).click());
    expect(duplicate).toHaveBeenCalledOnce();
  });

  it("keeps two actions as 40px buttons without a More", () => {
    render(<RowActions name="Old" actions={[{ label: "Restore", onClick: () => {} }, { label: "Delete permanently", onClick: () => {} }]} />);
    expect(container.textContent).not.toContain("More");
    expect([...container.querySelectorAll("button")].filter((b) => b.className.includes("min-h-10"))).toHaveLength(2);
  });
});

describe("SaveBar", () => {
  it("says Unsaved changes once a field of its form changes, and clears it on submit", () => {
    render(
      <form onSubmit={(e) => e.preventDefault()}>
        <input name="title" defaultValue="a" />
        <SaveBar label="Save" what="Storage" />
      </form>,
    );
    expect(container.textContent).not.toContain("Unsaved changes");
    const input = container.querySelector("input")!;
    act(() => {
      input.value = "b";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("Unsaved changes");
    act(() => {
      input.value = "a";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).not.toContain("Unsaved changes");
    act(() => {
      input.value = "c";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(container.textContent).not.toContain("Unsaved changes");
  });
});

describe("in place, not on top", () => {
  it("Run with parameters opens its form under the button, with no dialog", () => {
    render(<RunFlowButton flow="gsc_sync" label="Search Console sync" schema={{ type: "object", properties: {} }} />);
    const open = button("Run with parameters");
    act(() => open.click());
    expect(open.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const panel = container.querySelector(`#${CSS.escape(open.getAttribute("aria-controls")!)}`)!;
    expect(panel.textContent).toContain("Run Search Console sync");
    expect(panel.textContent).toContain("Start run");
    act(() => button("Cancel").click());
    expect(container.querySelector(`[aria-label="Run Search Console sync"]`)).toBeNull();
  });
});

describe("AdminHeader", () => {
  it("keeps the description to a sentence and folds the details under How this works", () => {
    const html = renderToStaticMarkup(<AdminHeader title="Reports" description="Every report." about="Stored in R2." breadcrumbs={[{ href: "/admin", label: "Dashboard" }]} />);
    expect(html).toMatch(/<details[^>]*><summary[^>]*>How this works/);
    expect(html).toContain("Stored in R2.");
    expect(html).toContain('aria-label="Breadcrumb"');
  });
});
