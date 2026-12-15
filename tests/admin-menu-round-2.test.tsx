// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { NavItem } from "@/lib/admin-menu";

/**
 * D-322, the owner's second round of menu changes: the views that were tabs or a Show select on Posts, Pages, Comments,
 * Messages, Bookings, Media → History and Calendar → Promotion are menu entries (addresses with a query), an entry can
 * sit two levels down (Promotion's views, History's Images and Videos), and some entries were renamed.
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
  { href: "/admin/promotion", label: "Promotion", section: "Editorial" },
  ...PROMOTION_VIEWS.map(([view, label]) => ({ href: promotionViewHref(view), label: `Promotion: ${label}`, section: "Editorial" })),
  { href: "/admin/posts", label: "Posts", section: "Editorial" },
  ...v.POST_VIEWS.map(([status, label]) => ({ href: v.postsViewHref(status), label: `Posts: ${label}`, section: "Editorial" })),
  { href: "/admin/posts/seo", label: "Bulk SEO editing", section: "Editorial" },
  { href: "/admin/media", label: "Media", section: "Editorial" },
  { href: "/admin/media/generate/history", label: "Media history", section: "Editorial" },
  ...v.MEDIA_HISTORY_VIEWS.map(([kind, label]) => ({ href: v.mediaHistoryHref(kind), label: `Media history: ${label}`, section: "Editorial" })),
  { href: "/admin/comments", label: "Comments", badge: 4, section: "Editorial" },
  ...v.COMMENT_VIEWS.map(([status, label]) => ({ href: `/admin/comments?status=${status}`, label: `Comments: ${label}`, section: "Editorial" })),
];

describe("views as menu entries (D-322)", () => {
  it("lists the owner's statuses under Posts, in their order, before Bulk SEO", () => {
    expect(v.POST_VIEWS.map(([, label]) => label)).toEqual(["Published", "Drafts", "All", "In review", "Scheduled", "Archived", "Trash"]);
    expect(v.postStatusOf("all")).toBe("");
    expect(v.postStatusOf("draft")).toBe("draft");
    expect(v.postStatusOf("nonsense")).toBe("");
    expect(v.mediaKindOf("video")).toBe("video");
    expect(v.mediaKindOf(undefined)).toBe(""); // History alone shows images and videos together
    expect(v.profileKindOf("image")).toBe("image");
    expect(v.profileKindOf("x")).toBeNull();
  });

  it("draws Promotion's views and History's kinds two levels down, with every entry above them", () => {
    const editorial = arrangeMenu(ITEMS).groups.find((g) => g.id === "editorial")!;
    const row = (href: string) => editorial.items.find((i) => i.href === href)!;
    expect(row(promotionViewHref("strategies"))).toMatchObject({ title: "Strategies", parent: "/admin/promotion", ancestors: ["/admin/promotion", "/admin/calendar"], depth: 2 });
    expect(row(v.mediaHistoryHref("video"))).toMatchObject({ title: "Videos", ancestors: ["/admin/media/generate/history", "/admin/media"], depth: 2 });
    expect(row(v.postsViewHref("trash"))).toMatchObject({ title: "Trash", depth: 1 });
    // The badge of a group counts each page once: views carry none.
    expect(editorial.badge).toBe(4);
    expect(MENU_PLACES.find(([href]) => href === "/admin/review")![1].title).toBe("Review");
  });

  it("marks the view that is open, and keeps every entry above it open", () => {
    const cur = (p: string, q = "") => currentOf(ITEMS, p, new URLSearchParams(q))?.href;
    expect(cur("/admin/posts", "status=draft&q=kubernetes")).toBe("/admin/posts?status=draft");
    expect(cur("/admin/posts")).toBe("/admin/posts");
    expect(cur("/admin/comments", "status=reported")).toBe("/admin/comments?status=reported");
    expect(cur("/admin/media/generate/history", "kind=video")).toBe("/admin/media/generate/history?kind=video");
    expect(cur("/admin/promotion", "pshow=posted")).toBe("/admin/promotion?pshow=posted");
    expect(subsShown("/admin/media", "/admin/calendar", ["/admin/media/generate/history", "/admin/media"], { "/admin/media": false })).toBe(true);
    expect(subsShown("/admin/media", "/admin/calendar", undefined, { "/admin/media": false })).toBe(false);
  });

  it("indents the second level further and hides it while any entry above is folded", () => {
    pathname = "/admin/media/generate/history";
    search = "kind=video";
    const open = renderToStaticMarkup(<AdminSidebar items={ITEMS} role="admin" />);
    const videos = open.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/admin\/media\/generate\/history\?kind=video"[\s\S]*?<\/li>/)![0];
    expect(videos).not.toMatch(/^<li[^>]*hidden/);
    expect(videos).toContain("pl-11");
    expect(videos).toContain('aria-current="page"');

    pathname = "/admin/calendar";
    search = "";
    const folded = renderToStaticMarkup(<AdminSidebar items={ITEMS} role="admin" prefs={{ rail: false, pins: [], subs: { "/admin/media": false, "/admin/media/generate/history": true } }} />);
    const images = folded.match(/<li[^>]*>(?:(?!<\/li>)[\s\S])*href="\/admin\/media\/generate\/history\?kind=image"/)![0];
    expect(images).toMatch(/^<li[^>]*hidden/);
  });
});
