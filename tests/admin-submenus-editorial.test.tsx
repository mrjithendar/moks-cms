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
const { MEDIA_HISTORY_VIEWS, mediaHistoryHref, PAGES_TRASH_HREF, POST_VIEWS, postsViewHref } = await import("@/lib/admin-views");

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");

/** What the layout lists for an admin with the SEO agent set up: the Editorial group only. */
const EDITORIAL: NavItem[] = [
  { href: "/admin/calendar", label: "Editorial calendar", section: "Editorial" },
  { href: "/admin/posts", label: "Posts", section: "Editorial" },
  ...POST_VIEWS.map(([status, label]) => ({ href: postsViewHref(status), label: `Posts: ${label}`, section: "Editorial" })),
  { href: "/admin/posts/seo", label: "Bulk SEO editing", section: "Editorial" },
  { href: "/admin/pages", label: "Pages", section: "Editorial" },
  { href: PAGES_TRASH_HREF, label: "Pages: Trash", section: "Editorial" },
  { href: "/admin/media", label: "Media", section: "Editorial" },
  { href: "/admin/media/alt-text", label: "Alt text suggestions", section: "Editorial" },
  { href: "/admin/media/generate", label: "Generate media", section: "Editorial" },
  { href: "/admin/media/generate/history", label: "Media history", section: "Editorial" },
  ...MEDIA_HISTORY_VIEWS.map(([kind, label]) => ({ href: mediaHistoryHref(kind), label: `Media history: ${label}`, section: "Editorial" })),
  { href: "/admin/categories", label: "Categories", section: "Editorial" },
  { href: "/admin/tags", label: "Tags", section: "Editorial" },
  { href: "/admin/comments", label: "Comments", section: "Editorial" },
  { href: "/admin/messages", label: "Messages", section: "Editorial" },
  { href: "/admin/bookings", label: "Bookings", section: "Editorial" },
  { href: "/admin/calendar/settings", label: "Editorial settings", section: "Editorial" },
  { href: "/admin/calendar/settings/discovery", label: "Discovery settings", section: "Editorial" },
  { href: "/admin/calendar/settings/writing", label: "Writing settings", section: "Editorial" },
  { href: "/admin/calendar/settings/publishing", label: "Publishing settings", section: "Editorial" },
  { href: "/admin/content/sources", label: "Content sources", section: "Editorial" },
  { href: "/admin/content/topics", label: "Topic categories", section: "Editorial" },
  { href: "/admin/content/profiles?kind=writing", label: "Writing profiles", section: "Editorial" },
  { href: "/admin/content/profiles?kind=image", label: "Image profiles", section: "Editorial" },
];
const RECORDS = ["/admin/content/sources", "/admin/content/topics", "/admin/content/profiles?kind=writing", "/admin/content/profiles?kind=image"];

describe("Editorial sub-items (D-319)", () => {
  it("draws Posts' statuses and Bulk SEO under Posts, three Media pages under Media, and seven pages under Settings, in order (D-319, D-322)", () => {
    const under = (parent: string) => MENU_PLACES.filter(([, p]) => p.parent === parent).map(([href, p]) => [href, p.title]);
    expect(under("/admin/posts")).toEqual([
      ["/admin/posts?status=published", "Published"],
      ["/admin/posts?status=draft", "Drafts"],
      ["/admin/posts?status=all", "All"],
      ["/admin/posts?status=review", "In review"],
      ["/admin/posts?status=scheduled", "Scheduled"],
      ["/admin/posts?status=archived", "Archived"],
      ["/admin/posts?status=trash", "Trash"],
      ["/admin/posts/seo", "Bulk SEO"],
    ]);
    expect(under("/admin/pages")).toEqual([["/admin/pages?view=trash", "Trash"]]);
    expect(under("/admin/media")).toEqual([
      ["/admin/media/alt-text", "Alt text review"],
      ["/admin/media/generate", "Generate"],
      ["/admin/media/generate/history", "History"],
    ]);
    expect(under("/admin/media/generate/history")).toEqual([
      ["/admin/media/generate/history?kind=image", "Images"],
      ["/admin/media/generate/history?kind=video", "Videos"],
    ]);
    expect(under("/admin/calendar/settings")).toEqual([
      ["/admin/calendar/settings/discovery", "Discovery"],
      ["/admin/calendar/settings/writing", "Writing"],
      ["/admin/calendar/settings/publishing", "Publishing"],
      ["/admin/content/sources", "Sources"],
      ["/admin/content/topics", "Categories"],
      ["/admin/content/profiles?kind=writing", "Writing profiles"],
      ["/admin/content/profiles?kind=image", "Image profiles"],
    ]);
    // Comments, Messages and Bookings list their views (D-322); Categories and Tags keep no sub-items.
    expect(under("/admin/comments").map(([, t]) => t)).toEqual(["Pending", "Reported", "Approved", "Hidden", "Removed", "All", "Discussions"]);
    expect(under("/admin/messages").map(([, t]) => t)).toEqual(["All", "New", "Read", "Archived", "Enquiries"]);
    expect(under("/admin/bookings").map(([, t]) => t)).toEqual(["Upcoming", "Past", "Cancelled", "All"]);
    for (const href of ["/admin/categories", "/admin/tags"]) expect(under(href), href).toEqual([]);
    expect(MENU_PLACES.find(([href]) => href === "/admin/content/sources")![1].parent).toBe("/admin/calendar/settings");
  });

  it("is the Editorial group as an admin with the SEO agent sees it", () => {
    const editorial = arrangeMenu(EDITORIAL).groups.find((g) => g.id === "editorial")!;
    expect(editorial.items.map((i) => `${"  ".repeat(i.depth ?? (i.parent ? 1 : 0))}${i.title}`)).toEqual([
      "Calendar",
      "Posts",
      "  Published",
      "  Drafts",
      "  All",
      "  In review",
      "  Scheduled",
      "  Archived",
      "  Trash",
      "  Bulk SEO",
      "Pages",
      "  Trash",
      "Media",
      "  Alt text review",
      "  Generate",
      "  History",
      "    Images",
      "    Videos",
      "Categories",
      "Tags",
      "Comments",
      "Messages",
      "Bookings",
      "Settings",
      "  Discovery",
      "  Writing",
      "  Publishing",
      "  Sources",
      "  Categories",
      "  Writing profiles",
      "  Image profiles",
    ]);
  });

  it("leaves the Library's record pages out while the SEO agent is not set up, and authors keep Posts' and Media's sub-pages", () => {
    const layout = read("src/app/admin/layout.tsx");
    // The record pages are listed only inside the `seoAgent ?` block (their layout's ModuleGate shows the set-up notice).
    const agentBlock = layout.match(/\.\.\.\(seoAgent\s*\?\s*\[([\s\S]*?)\]\s*: \[\]\)/)?.[1] ?? "";
    for (const ref of ['href: "/admin/content/sources"', 'href: "/admin/content/topics"', 'href: profilesHref("writing")', 'href: profilesHref("image")']) {
      expect(agentBlock, ref).toContain(ref);
      expect(layout.split(ref)).toHaveLength(2);
    }
    // Outside every `isAdmin ?` block: the pages an author may open (Generate, Alt text and Bulk SEO check admin or author).
    const forAuthors = [...layout.replace(/\.\.\.\(isAdmin\s*\?[\s\S]*?: \[\]\)/g, "").matchAll(/href: "(\/admin[^"]*)"/g)].map((m) => m[1]);
    for (const href of ["/admin/posts/seo", "/admin/media/alt-text", "/admin/media/generate", "/admin/media/generate/history"]) expect(forAuthors, href).toContain(href);
    for (const p of ["generate/page.tsx", "generate/history/page.tsx", "alt-text/page.tsx"]) expect(read(`src/app/admin/media/${p}`), p).toContain('requireRole("admin", "author")');
    expect(read("src/app/admin/posts/seo/page.tsx")).toContain('requireRole("admin", "author")');

    const withoutAgent = arrangeMenu(EDITORIAL.filter((i) => !RECORDS.includes(i.href))).groups[0]!;
    expect(withoutAgent.items.filter((i) => i.parent === "/admin/calendar/settings").map((i) => i.title)).toEqual(["Discovery", "Writing", "Publishing"]);
    const author = arrangeMenu(EDITORIAL.filter((i) => !i.href.startsWith("/admin/calendar") && !RECORDS.includes(i.href) && !["/admin/messages", "/admin/bookings"].includes(i.href))).groups[0]!;
    expect(author.items.filter((i) => i.parent && !i.href.includes("?")).map((i) => [i.title, i.parent])).toEqual([
      ["Bulk SEO", "/admin/posts"],
      ["Alt text review", "/admin/media"],
      ["Generate", "/admin/media"],
      ["History", "/admin/media"],
    ]);
  });

  it("marks each sub-page current, and the pages under it", () => {
    const cur = (p: string, q = "") => currentOf(EDITORIAL, p, new URLSearchParams(q))?.href;
    expect(cur("/admin/posts/seo", "missingTitle=1")).toBe("/admin/posts/seo");
    expect(cur("/admin/posts/abc")).toBe("/admin/posts");
    expect(cur("/admin/media/alt-text", "status=accepted")).toBe("/admin/media/alt-text");
    expect(cur("/admin/media/generate", "job=1")).toBe("/admin/media/generate");
    expect(cur("/admin/media/generate/history")).toBe("/admin/media/generate/history");
    expect(cur("/admin/media")).toBe("/admin/media");
    for (const p of ["discovery", "writing", "publishing"]) expect(cur(`/admin/calendar/settings/${p}`, "section=comments"), p).toBe(`/admin/calendar/settings/${p}`);
    expect(cur("/admin/calendar/settings", "group=content")).toBe("/admin/calendar/settings");
    expect(cur("/admin/calendar/discovery")).toBe("/admin/calendar"); // the Calendar's Discovery is not this list's (D-315)
    for (const href of RECORDS) {
      const [p, q = ""] = href.split("?");
      expect(cur(p!, q), href).toBe(href);
      if (!q) expect(cur(`${href}/abc`), href).toBe(href);
    }
    // The profiles' two entries are one page with `kind` (D-322); the plain address redirects to the writing profiles.
    // Entries now: no MENU_HOMES line; someone without the entry (the agent not set up) gets Editorial settings.
    expect(MENU_HOMES.some(([p]) => RECORDS.includes(p))).toBe(false);
    const noRecords = EDITORIAL.filter((i) => !RECORDS.includes(i.href));
    expect(currentOf(noRecords, "/admin/content/topics")?.href).toBe("/admin/calendar/settings");
  });
});

describe("Editorial settings on four pages (D-319)", () => {
  it("keeps General and Content Types and puts the other sections on Discovery, Writing and Publishing, each once, in the brief's order", () => {
    expect(es.EDITORIAL_SETTINGS_PAGES.map((p) => [p.id, p.path, p.short])).toEqual([
      ["main", "/admin/calendar/settings", "Editorial settings"],
      ["discovery", "/admin/calendar/settings/discovery", "Discovery"],
      ["writing", "/admin/calendar/settings/writing", "Writing"],
      ["publishing", "/admin/calendar/settings/publishing", "Publishing"],
    ]);
    expect(es.EDITORIAL_SETTINGS_PAGES.flatMap((p) => p.sections)).toEqual(es.EDITORIAL_SETTINGS_SECTIONS.map((s) => s.id));
    expect(es.EDITORIAL_SETTINGS_PAGES.map((p) => p.sections.length)).toEqual([2, 4, 4, 3]);
  });

  it("sends every form's address to the page that holds it (settingsHref, the category redirect, old settings pages)", () => {
    for (const s of es.contentRegistrySections()) {
      const sec = es.sectionOfSetting(s.id)!;
      expect(areas.settingsHref(s.id).split("?")[0], s.id).toBe(es.editorialSectionPath(sec.id));
    }
    expect(areas.settingsHref("topic-discovery")).toBe("/admin/calendar/settings/discovery?section=topic-discovery");
    expect(areas.settingsHref("quality-review")).toBe("/admin/calendar/settings/writing?section=quality-review");
    expect(areas.settingsHref("stuck-alerts")).toBe("/admin/calendar/settings/publishing?section=stuck-alerts");
    expect(areas.settingsHref("editorial-publishing")).toBe("/admin/calendar/settings/publishing?section=editorial-publishing");
    expect(areas.settingsHref("editorial-history")).toBe("/admin/calendar/settings?section=editorial-history");
    expect(areas.settingsCategoryHref("editorial")).toBe("/admin/calendar/settings");
    expect(areas.calendarSettingsTarget("editorial", { section: "topic-ranking", ok: "Saved." })).toBe("/admin/calendar/settings/discovery?section=topic-ranking&ok=Saved.");
    expect(areas.movedTo("/admin/integrations", { section: "image-limits", q: "x" })).toBe("/admin/calendar/settings/writing?section=media-limits&q=x");
    expect(areas.movedTo("/admin/automation", { section: "reports" })).toBe("/admin/calendar/settings/publishing?section=reports");
  });

  it("knows the page of every old address: ?section=, ?open=, ?panel=, ?group= and ?tab=", () => {
    const page = (q: string) => {
      const p = new URLSearchParams(q);
      return es.pageOfQuery((k) => p.get(k));
    };
    expect(page("")).toBeUndefined();
    expect(page("section=comments")).toBe("publishing");
    expect(page("section=gemini")).toBe("writing"); // an old section id
    expect(page("section=editorial-publishing&panel=publishing-schedule")).toBe("discovery");
    expect(page("section=editorial-publishing")).toBe("publishing");
    expect(page("open=research")).toBe("writing");
    expect(page("open=general")).toBe("main");
    expect(page("panel=links-sources")).toBe("discovery");
    expect(page("panel=links-topics")).toBe("main");
    expect(page("panel=links-profiles")).toBe("writing");
    expect(page("group=calendar&connected=1")).toBe("main");
    expect(page("group=content")).toBe("main");
    expect(page("group=library")).toBe("discovery");
    expect(page("group=planning")).toBe("discovery");
    expect(page("group=media")).toBe("writing");
    expect(page("tab=generation")).toBe("writing");
    expect(page("group=promotion")).toBe("publishing");
    expect(page("group=reports")).toBe("publishing");
    // A section's link (its anchor cannot be redirected on the server) names its page.
    expect(es.editorialSettingsHref("topic-validation")).toBe("/admin/calendar/settings/discovery?open=topic-validation#editorial-settings-topic-validation");
    // The calendar's links to its settings.
    expect(read("src/components/editorial/CalendarViews.tsx")).toContain("settingsHref(section)");
  });

  it("redirects an address naming another page's section there, with the whole query", async () => {
    type P = (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
    const main = (await import("@/app/admin/(growth)/calendar/settings/page")).default as unknown as P;
    const writing = (await import("@/app/admin/(growth)/calendar/settings/writing/page")).default as unknown as P;
    const go = async (Page: P, q: Record<string, string>) => {
      redirects.length = 0;
      await expect(Page({ searchParams: Promise.resolve(q) })).rejects.toThrow("NEXT_REDIRECT");
      return redirects[0];
    };
    expect(await go(main, { section: "comments", ok: "Comments saved." })).toBe("/admin/calendar/settings/publishing?section=comments&ok=Comments+saved.");
    expect(await go(main, { group: "media" })).toBe("/admin/calendar/settings/writing?group=media");
    expect(await go(main, { tab: "sources" })).toBe("/admin/calendar/settings/discovery?tab=sources");
    expect(await go(main, { open: "notifications" })).toBe("/admin/calendar/settings/publishing?open=notifications");
    expect(await go(main, { panel: "publishing-schedule" })).toBe("/admin/calendar/settings/discovery?panel=publishing-schedule");
    expect(await go(writing, { section: "editorial-publishing", panel: "publishing-schedule", ok: "Saved." })).toBe("/admin/calendar/settings/discovery?section=editorial-publishing&panel=publishing-schedule&ok=Saved.");
    expect(await go(writing, { section: "content-structure" })).toBe("/admin/calendar/settings?section=content-structure");
    expect(await go(writing, { section: "llm" })).toBe("/admin/settings/integrations?section=llm");
  });
});

describe("the search finds every section, on whichever page it is (D-319)", () => {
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

  it("lists the matching sections of the other pages, each a link to its page", async () => {
    const { EditorialSettingsSearch } = await import("@/components/editorial/EditorialSettingsSections");
    const elsewhere = [
      { id: "images", page: "Writing", title: "Images", description: "Featured and in-article images.", keywords: ["featured images"], entries: [{ title: "AI alt text", description: "The vision model that suggests alt text.", keywords: ["alt text"] }], href: es.editorialSettingsHref("images") },
      { id: "comments", page: "Publishing", title: "Comments", description: "Whether readers can comment.", keywords: [], entries: [{ title: "Comments & moderation", description: "Moderation.", keywords: [] }], href: es.editorialSettingsHref("comments") },
    ];
    act(() => root.render(<EditorialSettingsSearch elsewhere={elsewhere}>{[]}</EditorialSettingsSearch>));
    const box = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(box.placeholder).toMatch(/^Search editorial settings/);
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(box, value);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    expect(container.querySelectorAll("a").length).toBe(0);
    type("alt text");
    const links = [...container.querySelectorAll("a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Writing → Images", "/admin/calendar/settings/writing?open=images#editorial-settings-images"]]);
    expect(container.textContent).toContain("AI alt text");
    type("nothing like this");
    expect(container.querySelectorAll("a").length).toBe(0);
  });

  it("gets every section of the other pages from the page (13 in all, whatever page it is on)", () => {
    const view = read("src/app/admin/(growth)/calendar/settings/EditorialSettingsView.tsx");
    expect(view).toContain("<EditorialSettingsSearch elsewhere={elsewhere}>");
    // Each page draws its own sections and lists the others': together the thirteen.
    for (const p of es.EDITORIAL_SETTINGS_PAGES) {
      const others = es.EDITORIAL_SETTINGS_PAGES.filter((x) => x.id !== p.id).flatMap((x) => x.sections);
      expect([...p.sections, ...others].sort(), p.id).toEqual(es.EDITORIAL_SETTINGS_SECTIONS.map((s) => s.id).sort());
    }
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
