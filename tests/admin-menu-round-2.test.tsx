// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { NavItem } from "@/lib/admin-menu";

/**
 * D-322 made the views that were tabs or a Show select (Posts', Pages', Comments', Messages', Bookings', Media →
 * History's and Calendar → Promotion's) menu entries. Phase 03 (D-342, the owner's Editorial spec) took Editorial's out
 * of the menu again: Editorial is nine direct entries, and each page offers its views in a Show picker
 * (components/admin/PagePicker.tsx). Messages' and Bookings' views stay entries, under Administration.
 */
let pathname = "/admin/calendar";
let search = "";
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams(search), useRouter: () => ({ push: () => {} }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { AdminSidebar } = await import("@/components/admin/AdminNav");
const { arrangeMenu, currentOf, MENU_PLACES, subsShown } = await import("@/lib/admin-menu");
const v = await import("@/lib/admin-views");
const { PROMOTION_VIEWS, promotionViewHref } = await import("@/lib/editorial/calendar-address-keys");

const ITEMS: NavItem[] = [
  { href: "/admin/calendar", label: "Editorial calendar", section: "Editorial" },
  { href: "/admin/posts", label: "Posts", section: "Editorial" },
  { href: "/admin/media", label: "Media", section: "Editorial" },
  { href: "/admin/comments", label: "Comments", badge: 4, section: "Editorial" },
  { href: "/admin/messages", label: "Messages", badge: 2, section: "Administration" },
  ...v.MESSAGE_VIEWS.map(([status, label]) => ({ href: `/admin/messages?status=${status}`, label: `Messages: ${label}`, section: "Administration" })),
];

describe("Editorial's views are picked on their pages (Phase 03, D-342)", () => {
  it("keeps the owner's statuses for Posts, in their order", () => {
    expect(v.POST_VIEWS.map(([, label]) => label)).toEqual(["Published", "Drafts", "All", "In review", "Scheduled", "Archived", "Trash"]);
    expect(v.postStatusOf("all")).toBe("");
    expect(v.postStatusOf("draft")).toBe("draft");
    expect(v.postStatusOf("nonsense")).toBe("");
    expect(v.mediaKindOf("video")).toBe("video");
    expect(v.mediaKindOf(undefined)).toBe(""); // History alone shows images and videos together
    expect(v.profileKindOf("image")).toBe("image");
    expect(v.profileKindOf("x")).toBeNull();
  });

  it("has no menu entry for a view of Posts, Pages, Media, Comments or Promotion (Bulk SEO and Media's tools are sub-items again, D-447); each page's Show picker offers them all", () => {
    const views = [
      ...PROMOTION_VIEWS.map(([view]) => promotionViewHref(view)),
      "/admin/promotion",
      ...v.POST_VIEWS.map(([status]) => v.postsViewHref(status)),
      v.PAGES_TRASH_HREF,
      ...v.MEDIA_HISTORY_VIEWS.map(([kind]) => v.mediaHistoryHref(kind)),
      ...v.COMMENT_VIEWS.map(([status]) => `/admin/comments?status=${status}`),
    ];
    const placed = new Set(MENU_PLACES.map(([href]) => href));
    expect(views.filter((href) => placed.has(href))).toEqual([]);
    const tools = new Map(MENU_PLACES.map(([href, p]) => [href, p.parent]));
    expect(["/admin/posts/seo", "/admin/media/alt-text", "/admin/media/generate", "/admin/media/generate/history"].map((href) => tools.get(href))).toEqual(["/admin/posts", "/admin/media", "/admin/media", "/admin/media"]);
    const picked = new Set([...v.POSTS_PICKER, ...v.PAGES_PICKER, ...v.MEDIA_PICKER, ...v.COMMENTS_PICKER].map((o) => o.href));
    for (const href of [...v.POST_VIEWS.filter(([s]) => s !== "all").map(([status]) => v.postsViewHref(status)), "/admin/posts", "/admin/posts/seo", v.PAGES_TRASH_HREF, "/admin/pages", "/admin/media", "/admin/media/alt-text", "/admin/media/generate", "/admin/media/generate/history", ...v.MEDIA_HISTORY_VIEWS.map(([kind]) => v.mediaHistoryHref(kind)), "/admin/comments", ...v.COMMENT_VIEWS.filter(([s]) => s !== "pending").map(([status]) => `/admin/comments?status=${status}`)]) {
      expect(picked.has(href), href).toBe(true);
    }
    // Each picker's options are distinct.
    for (const list of [v.POSTS_PICKER, v.PAGES_PICKER, v.MEDIA_PICKER, v.COMMENTS_PICKER]) expect(new Set(list.map((o) => o.id)).size).toBe(list.length);
  });

  it("marks the page that holds the open view; Messages' views stay entries of their own", () => {
    const cur = (p: string, q = "") => currentOf(ITEMS, p, new URLSearchParams(q))?.href;
    expect(cur("/admin/posts", "status=draft&q=kubernetes")).toBe("/admin/posts");
    expect(cur("/admin/comments", "status=reported")).toBe("/admin/comments");
    expect(cur("/admin/media/generate/history", "kind=video")).toBe("/admin/media");
    expect(cur("/admin/promotion", "pshow=posted")).toBe("/admin/calendar");
    expect(cur("/admin/messages", "status=archived")).toBe("/admin/messages?status=archived");
    const admin = arrangeMenu(ITEMS).groups.find((g) => g.id === "admin")!;
    expect(admin.items.find((i) => i.href === "/admin/messages?status=archived")).toMatchObject({ parent: "/admin/messages", depth: 1 });
    // The badge of a group counts each page once: views carry none.
    expect(arrangeMenu(ITEMS).groups.find((g) => g.id === "editorial")!.badge).toBe(4);
    expect(subsShown("/admin/messages", "/admin/calendar", ["/admin/messages"], { "/admin/messages": false })).toBe(true);
    expect(subsShown("/admin/messages", "/admin/calendar", undefined, { "/admin/messages": false })).toBe(false);
  });

  it("hides a view entry while its entry is folded, never the open one", () => {
    pathname = "/admin/messages";
    search = "status=archived";
    const open = renderToStaticMarkup(<AdminSidebar items={ITEMS} role="admin" prefs={{ rail: false, pins: [], subs: { "/admin/messages": false } }} />);
    const archived = open.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/admin\/messages\?status=archived"[\s\S]*?<\/li>/)![0];
    expect(archived).not.toMatch(/^<li[^>]*hidden/);
    expect(archived).toContain('aria-current="page"');

    pathname = "/admin/calendar";
    search = "";
    const folded = renderToStaticMarkup(<AdminSidebar items={ITEMS} role="admin" prefs={{ rail: false, pins: [], subs: { "/admin/messages": false } }} />);
    const other = folded.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/admin\/messages\?status=archived"/)![0];
    expect(other).toMatch(/^<li[^>]*hidden/);
  });
});
