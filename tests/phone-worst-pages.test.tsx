// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/admin", useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode; prefetch?: boolean }) => { delete rest.prefetch; return <a href={href} {...rest}>{children}</a>; } }));
vi.mock("@/app/admin/pages/actions", () => ({ deletePageAction: vi.fn(), restorePageAction: vi.fn(), trashPageAction: vi.fn() }));

const { PhoneSort } = await import("@/components/admin/PhoneSort");
const { Table } = await import("@/components/admin/ui");
const { AddUserPanels } = await import("@/app/admin/users/AddUserPanels");
const { PageRowActions } = await import("@/app/admin/pages/PageRowActions");

/** UI plan phase 3 (D-335): the admin pages that were hardest on a phone. */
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

describe("PhoneSort", () => {
  it("is a select that keeps the page's other keys and replaces its own", () => {
    const html = renderToStaticMarkup(<PhoneSort options={[["clicks", "Clicks"], ["ctr", "Lowest CTR"]]} current="ctr" keep={[["range", "28d"], ["sort", "clicks"]]} />);
    expect(html).toContain('name="range" value="28d"');
    expect(html).not.toContain('type="hidden" name="sort"');
    expect(html).toMatch(/<select[^>]*name="sort"/);
    expect(html).toContain("sm:hidden");
  });
});

describe("Table stack modes", () => {
  it("marks a table of figures for the phone grid, a plain one for cards, and none when it opts out", () => {
    const row = <tr><td>a</td></tr>;
    expect(renderToStaticMarkup(<Table stack="grid" head={<tr><th>A</th></tr>}>{row}</Table>)).toContain('data-stack="grid"');
    expect(renderToStaticMarkup(<Table head={<tr><th>A</th></tr>}>{row}</Table>)).toContain('data-stack=""');
    expect(renderToStaticMarkup(<Table stack={false} head={<tr><th>A</th></tr>}>{row}</Table>)).not.toContain("data-stack");
  });
});

describe("Users: add someone in place", () => {
  it("shows two buttons and opens one form at a time under them", () => {
    const action = vi.fn(async () => {});
    render(<AddUserPanels invite={action} create={action} passwordHint=" At least 12 characters." passwordMin={12} passwordMax={128} />);
    expect(container.querySelector("form")).toBeNull();
    act(() => button("Invite demo user").click());
    expect(button("Invite demo user").getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("#invite-email")).not.toBeNull();
    act(() => button("Add user with a password").click());
    expect(container.querySelector("#invite-email")).toBeNull();
    expect(container.querySelector("#create-password")).not.toBeNull();
    act(() => button("Close").click());
    expect(container.querySelector("form")).toBeNull();
  });
});

describe("Pages list row actions", () => {
  it("uses the shared row actions, folding under More on a phone", () => {
    render(<PageRowActions slug="about" title="About" trash={false} />);
    expect(button("More actions for About")).toBeTruthy();
    expect(container.textContent).toContain("Trash");
  });
});
