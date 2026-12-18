// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavItem } from "@/lib/admin-menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const redirects: string[] = [];
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/calendar/settings/discovery",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  redirect: (to: string) => {
    redirects.push(to);
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
// The settings pages are server components; this file runs in a browser-like environment for the search box.
vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { arrangeMenu, currentOf, MENU_HOMES, MENU_PLACES } = await import("@/lib/admin-menu");
const areas = await import("@/lib/settings-areas");
const es = await import("@/lib/editorial-settings");
const { generateTabTarget } = await import("@/lib/media-gen/legacy-generate-addresses");

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");

/** What the layout lists for an admin with the SEO agent set up: the Editorial group only (Phase 03, D-342). */
const EDITORIAL: NavItem[] = [
  { href: "/admin/calendar", label: "Calendar", section: "Editorial" },
  { href: "/admin/posts", label: "Posts", section: "Editorial" },
  { href: "/admin/pages", label: "Pages", section: "Editorial" },
  { href: "/admin/media", label: "Media", section: "Editorial" },
  { href: "/admin/categories", label: "Categories", section: "Editorial" },
  { href: "/admin/tags", label: "Tags", section: "Editorial" },
  { href: "/admin/comments", label: "Comments", section: "Editorial" },
  { href: "/admin/content/sources", label: "Content sources", section: "Editorial" },
  { href: "/admin/calendar/settings", label: "Editorial settings", section: "Editorial" },
];

describe("Editorial: eight top entries with their sub-items back (D-448, after Phase 03's D-342)", () => {
  const TOP = ["Calendar", "Posts", "Pages", "Media", "Categories", "Tags", "Comments", "Editorial settings"];
  const SUBS: Record<string, string[]> = {
    "/admin/calendar": ["/admin/calendar?panels=planner", "/admin/calendar?panels=discovery", "/admin/calendar?panels=review", "/admin/calendar?panels=results", "/admin/calendar?panels=promotion"],
    "/admin/posts": ["/admin/posts/seo"],
    "/admin/media": ["/admin/media/alt-text", "/admin/media/generate", "/admin/media/generate/history"],
    "/admin/calendar/settings": ["/admin/calendar/settings?open=topic-discovery", "/admin/calendar/settings?open=content-writing", "/admin/calendar/settings?open=publishing", "/admin/content/sources", "/admin/content/topics", "/admin/content/profiles"],
  };

  it("lists Calendar, Posts, Pages, Media, Categories, Tags, Comments and Editorial settings, with the sub-items #580 removed back under them", () => {
    const editorial = MENU_PLACES.filter(([, p]) => p.group === "editorial");
    const top = editorial.filter(([, p]) => !p.parent);
    expect(top.map(([href, p]) => p.title ?? EDITORIAL.find((i) => i.href === href)!.label)).toEqual(TOP);
    const subs: Record<string, string[]> = {};
    for (const [href, p] of editorial) if (p.parent) (subs[p.parent] ??= []).push(href);
    expect(subs).toEqual(SUBS);
    // Exactly one Calendar page entry; its panels are links to that one page, not pages of their own.
    expect(MENU_PLACES.filter(([href]) => href === "/admin/calendar")).toHaveLength(1);
    for (const href of SUBS["/admin/calendar"]!) expect(href.split("?")[0]).toBe("/admin/calendar");
  });

  it("is the Editorial group as an admin with the SEO agent sees it: Content sources under Editorial settings", () => {
    const editorial = arrangeMenu(EDITORIAL).groups.find((g) => g.id === "editorial")!;
    expect(editorial.items.map((i) => i.title)).toEqual([...TOP, "Content sources"]);
    for (const i of editorial.items) expect(i.parent, i.href).toBe(i.href === "/admin/content/sources" ? "/admin/calendar/settings" : undefined);
  });

  it("lists the Library pages only for an admin with the SEO agent; authors get the content pages and their tools", () => {
    const layout = read("src/app/admin/layout.tsx");
    expect(layout).toMatch(/\.\.\.\(isAdmin\s*\?\s*\(seoAgent\s*\?\s*\[\s*\{ href: "\/admin\/content\/sources", label: "Content sources", section: "Editorial" \}/);
    expect(layout.split('href: "/admin/content/sources"')).toHaveLength(2);
    const forAuthors = [...layout.replace(/\.\.\.\(isAdmin\s*\?[\s\S]*?: \[\]\)/g, "").matchAll(/href: "(\/admin[^"]*)"/g)].map((m) => m[1]);
    for (const href of ["/admin/posts", "/admin/posts/seo", "/admin/pages", "/admin/media", "/admin/media/alt-text", "/admin/media/generate", "/admin/media/generate/history", "/admin/categories", "/admin/tags", "/admin/comments"]) expect(forAuthors, href).toContain(href);
    for (const href of ["/admin/calendar", "/admin/calendar/settings", "/admin/content/sources"]) expect(forAuthors, href).not.toContain(href);
    // Generate, Alt text and Bulk SEO are pages an author may open.
    for (const p of ["generate/page.tsx", "generate/history/page.tsx", "alt-text/page.tsx"]) expect(read(`src/app/admin/media/${p}`), p).toContain('requireRole("admin", "author")');
    expect(read("src/app/admin/posts/seo/page.tsx")).toContain('requireRole("admin", "author")');
  });

  it("marks the entry a page belongs to", () => {
    const cur = (p: string, q = "") => currentOf(EDITORIAL, p, new URLSearchParams(q))?.href;
    expect(cur("/admin/posts/seo", "missingTitle=1")).toBe("/admin/posts");
    expect(cur("/admin/posts", "status=draft")).toBe("/admin/posts");
    expect(cur("/admin/posts/abc")).toBe("/admin/posts");
    expect(cur("/admin/pages", "view=trash")).toBe("/admin/pages");
    for (const p of ["/admin/media/alt-text", "/admin/media/generate", "/admin/media/generate/history"]) expect(cur(p), p).toBe("/admin/media");
    for (const p of ["discovery", "writing", "publishing"]) expect(cur(`/admin/calendar/settings/${p}`, "section=comments"), p).toBe("/admin/calendar/settings");
    expect(cur("/admin/calendar/settings", "group=content")).toBe("/admin/calendar/settings");
    for (const p of ["/admin/calendar/discovery", "/admin/calendar/planner", "/admin/calendar/results", "/admin/review", "/admin/promotion"]) expect(cur(p), p).toBe("/admin/calendar");
    expect(cur("/admin/content/sources")).toBe("/admin/content/sources");
    expect(cur("/admin/content/sources/abc")).toBe("/admin/content/sources");
    // Topic categories and the writing and image profiles are Editorial settings' record pages.
    expect(cur("/admin/content/topics")).toBe("/admin/calendar/settings");
    expect(cur("/admin/content/profiles", "kind=image")).toBe("/admin/calendar/settings");
    expect(MENU_HOMES.some(([p]) => p === "/admin/content/sources")).toBe(false);
  });
});

describe("Editorial settings on one page (Phase 03, D-342)", () => {
  it("is one page holding all thirteen sections, each once, in the brief's order", () => {
    expect(es.EDITORIAL_SETTINGS_PAGES.map((p) => [p.id, p.path, p.short])).toEqual([["main", "/admin/calendar/settings", "Editorial settings"]]);
    expect(es.EDITORIAL_SETTINGS_PAGES.flatMap((p) => p.sections)).toEqual(es.EDITORIAL_SETTINGS_SECTIONS.map((s) => s.id));
    expect(es.EDITORIAL_SETTINGS_PAGES[0]!.sections).toHaveLength(13);
  });

  it("sends every form's address to the one page (settingsHref, the category redirect, old settings pages)", () => {
    for (const s of es.contentRegistrySections()) {
      const sec = es.sectionOfSetting(s.id)!;
      expect(areas.settingsHref(s.id).split("?")[0], s.id).toBe(es.editorialSectionPath(sec.id));
      expect(es.editorialSectionPath(sec.id), s.id).toBe("/admin/calendar/settings");
    }
    expect(areas.settingsHref("topic-discovery")).toBe("/admin/calendar/settings?section=topic-discovery");
    expect(areas.settingsHref("stuck-alerts")).toBe("/admin/calendar/settings?section=stuck-alerts");
    expect(areas.settingsCategoryHref("editorial")).toBe("/admin/calendar/settings");
    expect(areas.calendarSettingsTarget("editorial", { section: "topic-ranking", ok: "Saved." })).toBe("/admin/calendar/settings?section=topic-ranking&ok=Saved.");
    expect(areas.movedTo("/admin/integrations", { section: "image-limits", q: "x" })).toBe("/admin/calendar/settings?section=media-limits&q=x");
    expect(areas.movedTo("/admin/automation", { section: "reports" })).toBe("/admin/calendar/settings?section=reports");
    expect(es.editorialSettingsHref("topic-validation")).toBe("/admin/calendar/settings?open=topic-validation#editorial-settings-topic-validation");
    expect(read("src/components/editorial/CalendarViews.tsx")).toContain("settingsHref(section)");
  });

  it("knows the section of every old address: ?section=, ?open=, ?panel=, ?group= and ?tab=, all on the one page", () => {
    const page = (q: string) => {
      const p = new URLSearchParams(q);
      return es.pageOfQuery((k) => p.get(k));
    };
    expect(page("")).toBeUndefined();
    for (const q of ["section=comments", "section=gemini", "open=research", "panel=links-sources", "group=media", "tab=generation", "group=reports"]) expect(page(q), q).toBe("main");
  });

  it("sends D-319's Discovery, Writing and Publishing pages to the one page with the whole query, opening their section", async () => {
    expect(es.LEGACY_EDITORIAL_SETTINGS_PAGES).toEqual({ discovery: "content-sources", writing: "content-writing", publishing: "publishing" });
    expect(es.legacyEditorialSettingsAddress("discovery", {})).toBe("/admin/calendar/settings?open=content-sources");
    expect(es.legacyEditorialSettingsAddress("writing", { ok: "Saved." })).toBe("/admin/calendar/settings?ok=Saved.&open=content-writing");
    expect(es.legacyEditorialSettingsAddress("publishing", { section: "comments", ok: "Comments saved." })).toBe("/admin/calendar/settings?section=comments&ok=Comments+saved.");
    expect(es.legacyEditorialSettingsAddress("writing", { open: ["images", "research"] })).toBe("/admin/calendar/settings?open=images");

    type P = (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
    const pages: Record<string, P> = {
      discovery: (await import("@/app/admin/(growth)/calendar/settings/discovery/page")).default as unknown as P,
      writing: (await import("@/app/admin/(growth)/calendar/settings/writing/page")).default as unknown as P,
      publishing: (await import("@/app/admin/(growth)/calendar/settings/publishing/page")).default as unknown as P,
    };
    const go = async (sub: string, q: Record<string, string>) => {
      const Page = pages[sub]!;
      redirects.length = 0;
      await expect(Page({ searchParams: Promise.resolve(q) })).rejects.toThrow("NEXT_REDIRECT");
      return redirects[0];
    };
    expect(await go("writing", { section: "editorial-publishing", panel: "publishing-schedule", ok: "Saved." })).toBe("/admin/calendar/settings?section=editorial-publishing&panel=publishing-schedule&ok=Saved.");
    expect(await go("discovery", { group: "library" })).toBe("/admin/calendar/settings?group=library");
    expect(await go("publishing", {})).toBe("/admin/calendar/settings?open=publishing");
  });

  it("sends a section of another settings category to Admin settings", async () => {
    type P = (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
    const main = (await import("@/app/admin/(growth)/calendar/settings/page")).default as unknown as P;
    redirects.length = 0;
    await expect(main({ searchParams: Promise.resolve({ section: "llm" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects[0]).toBe("/admin/settings/integrations?section=llm");
  });
});

describe("the settings search (D-319)", () => {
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

  it("filters the page's sections and lists sections it is given from elsewhere as links", async () => {
    const { EditorialSettingsSearch } = await import("@/components/editorial/EditorialSettingsSections");
    const elsewhere = [
      { id: "images", page: "Writing", title: "Images", description: "Featured and in-article images.", keywords: ["featured images"], entries: [{ title: "AI alt text", description: "The vision model that suggests alt text.", keywords: ["alt text"] }], href: es.editorialSettingsHref("images") },
    ];
    act(() => root.render(<EditorialSettingsSearch elsewhere={elsewhere}>{[]}</EditorialSettingsSearch>));
    const box = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(box.placeholder).toMatch(/^Search editorial settings/);
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(box, value);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    type("alt text");
    expect([...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/calendar/settings?open=images#editorial-settings-images"]);
    type("nothing like this");
    expect(container.querySelectorAll("a").length).toBe(0);
  });

  it("draws every section on the one page, so nothing is elsewhere", () => {
    const view = read("src/app/admin/(growth)/calendar/settings/EditorialSettingsView.tsx");
    expect(view).toContain("<EditorialSettingsSearch elsewhere={elsewhere}>");
    expect([...es.EDITORIAL_SETTINGS_PAGES[0]!.sections].sort()).toEqual(es.EDITORIAL_SETTINGS_SECTIONS.map((s) => s.id).sort());
  });
});

describe("Media → Generate and Generation history (D-319)", () => {
  it("sends Generate's old tab addresses to their page, keeping the other keys", () => {
    expect(generateTabTarget({})).toBeNull();
    expect(generateTabTarget({ job: "1" })).toBeNull();
    expect(generateTabTarget({ tab: "history" })).toBe("/admin/media/generate/history");
    expect(generateTabTarget({ tab: "history", job: "1", postId: "p" })).toBe("/admin/media/generate/history?job=1&postId=p");
    expect(generateTabTarget({ tab: "create", reuse: "2", postId: "p" })).toBe("/admin/media/generate?reuse=2&postId=p");
    expect(generateTabTarget({ tab: "create" })).toBe("/admin/media/generate");
    expect(generateTabTarget({ tab: ["history", "create"] })).toBe("/admin/media/generate/history");
    expect(read("src/app/admin/media/generate/page.tsx")).toMatch(/generateTabTarget\(sp\)[\s\S]*redirect\(moved\)/);
  });

  it("has no Create / History tabs: the form on Generate, the jobs on their own page, opening on Generate", () => {
    const workspace = read("src/app/admin/media/generate/Workspace.tsx");
    expect(workspace).not.toMatch(/role=\{?["'`]tab/);
    expect(workspace).not.toContain("function History");
    const history = read("src/app/admin/media/generate/history/History.tsx");
    expect(history).toContain("href={`/admin/media/generate?job=${j.id}`}");
    expect(read("tests/admin-no-new-tabs.test.ts")).not.toContain("src/app/admin/media/generate/Workspace.tsx");
    expect(read("src/app/admin/settings/sections/overviews.tsx")).not.toContain("generate?tab=history");
  });
});
