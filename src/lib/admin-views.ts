/**
 * Views of an admin page that are menu sub-entries (D-322, the owner's "no tabs, use submenus"): Posts' statuses,
 * Pages' trash, Media history's kinds, and Comments', Messages' and Bookings' filters, which were tabs on their pages,
 * plus the writing and image profiles, which shared one page. Each view is the page with a query; the page reads the
 * same key, so an old address keeps working.
 *
 * Pure and dependency-free: the menu (lib/admin-menu.ts, server and browser), the pages and the tests import it.
 */

/** Posts' statuses, in the menu's order. "all" lists every post that is not in the trash (the plain Posts page too). */
export const POST_VIEWS = [
  ["published", "Published"],
  ["draft", "Drafts"],
  ["all", "All"],
  ["review", "In review"],
  ["scheduled", "Scheduled"],
  ["archived", "Archived"],
  ["trash", "Trash"],
] as const;
export type PostView = (typeof POST_VIEWS)[number][0];
export const postsViewHref = (status: PostView) => `/admin/posts?status=${status}`;
/** The status filter for a `status` query value: "" (every post) for "all", nothing or anything unknown. */
export const postStatusOf = (status: string | undefined): Exclude<PostView, "all"> | "" =>
  POST_VIEWS.some(([s]) => s === status) && status !== "all" ? (status as Exclude<PostView, "all">) : "";

export const PAGES_TRASH_HREF = "/admin/pages?view=trash";

/** Media → History's kinds; the plain History page shows both. */
export const MEDIA_HISTORY_VIEWS = [
  ["image", "Images"],
  ["video", "Videos"],
] as const;
export type MediaHistoryView = (typeof MEDIA_HISTORY_VIEWS)[number][0];
export const mediaHistoryHref = (kind: MediaHistoryView) => `/admin/media/generate/history?kind=${kind}`;
export const mediaKindOf = (kind: string | undefined): MediaHistoryView | "" => (MEDIA_HISTORY_VIEWS.some(([k]) => k === kind) ? (kind as MediaHistoryView) : "");

/** Comments' filters (lib/comments.ts MODERATION_FILTERS, then Discussions); the plain page shows Pending. */
export const COMMENT_VIEWS = [
  ["pending", "Pending"],
  ["reported", "Reported"],
  ["approved", "Approved"],
  ["hidden", "Hidden"],
  ["removed", "Removed"],
  ["all", "All"],
  ["discussions", "Discussions"],
] as const;

/** Messages' filters; the plain page shows All. */
export const MESSAGE_VIEWS = [
  ["all", "All"],
  ["new", "New"],
  ["read", "Read"],
  ["archived", "Archived"],
  ["enquiries", "Enquiries"],
] as const;

/** Bookings' filters; the plain page shows Upcoming. */
export const BOOKING_VIEWS = [
  ["upcoming", "Upcoming"],
  ["past", "Past"],
  ["cancelled", "Cancelled"],
  ["all", "All"],
] as const;

/** The two kinds of profile, each its own menu entry under Editorial settings since D-322 (one page with both before). */
export type ProfileKind = "writing" | "image";
export const profilesHref = (kind: ProfileKind) => `/admin/content/profiles?kind=${kind}`;
export const profileKindOf = (kind: string | undefined): ProfileKind | null => (kind === "writing" || kind === "image" ? kind : null);

/** A view's name, for the page's heading ("Posts · Drafts"). */
export const viewTitle = (views: readonly (readonly [string, string])[], value: string | undefined) => views.find(([v]) => v === value)?.[1];

/**
 * The views of Editorial's pages as a page's Show select (components/admin/PagePicker.tsx). Phase 03 (D-342): the
 * Editorial menu group has nine direct entries and no sub-entries, so the views that were sub-entries since D-322
 * (Posts' statuses and Bulk SEO, Pages' trash, Media's tools and history, Comments' filters) are chosen on the page.
 */
export type ViewOption = { id: string; label: string; href: string };

export const POSTS_PICKER: readonly ViewOption[] = [
  { id: "all", label: "All posts", href: "/admin/posts" },
  ...POST_VIEWS.filter(([s]) => s !== "all").map(([status, label]) => ({ id: status, label, href: postsViewHref(status) })),
  { id: "seo", label: "Bulk SEO editing", href: "/admin/posts/seo" },
];

export const PAGES_PICKER: readonly ViewOption[] = [
  { id: "pages", label: "Pages", href: "/admin/pages" },
  { id: "trash", label: "Trash", href: PAGES_TRASH_HREF },
];

export const MEDIA_PICKER: readonly ViewOption[] = [
  { id: "library", label: "Media library", href: "/admin/media" },
  { id: "alt-text", label: "Alt text review", href: "/admin/media/alt-text" },
  { id: "generate", label: "Generate images and video", href: "/admin/media/generate" },
  { id: "history", label: "Generation history", href: "/admin/media/generate/history" },
  ...MEDIA_HISTORY_VIEWS.map(([kind, label]) => ({ id: `history-${kind}`, label: `Generation history: ${label}`, href: mediaHistoryHref(kind) })),
];

export const COMMENTS_PICKER: readonly ViewOption[] = COMMENT_VIEWS.map(([status, label]) => ({ id: status, label, href: status === "pending" ? "/admin/comments" : `/admin/comments?status=${status}` }));
