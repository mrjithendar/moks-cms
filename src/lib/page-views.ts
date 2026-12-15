/**
 * SEO Intelligence and AI & Automation (D-312, spec sections 10 and 11): pages that show one resource in different
 * ways are views of one menu entry, picked with one select above the page (components/admin/PageViewPicker.tsx, the
 * page picker of D-305), never a row of tabs or a second sidebar. This file is every group of views, in order. Each
 * view keeps its own address, so old links and bookmarks still open it, and the menu needs only a group's first page.
 *
 * - Keywords: the views of the keyword report (`/admin/keywords?view=`), the filters kept when switching. Content gaps
 *   is not one: it is a page of its own under Content opportunities (D-318).
 *
 * Content opportunities, Site audit and Reports were groups too until D-318, and AI settings until D-317: their pages
 * are sub-items in the menu now.
 *
 * Pure (the keyword view type is a type import), so pages and tests share it.
 */

import type { View } from "./seo-intel/keywords";
import { KEYWORD_VIEWS, keywordViewHref } from "./seo-workspace";

export type ViewGroupId = "keywords";
export type PageView = { id: string; label: string; href: string };

/** The select's label: the menu entry the views belong to. */
export const VIEW_GROUP_LABELS: Record<ViewGroupId, string> = {
  keywords: "Keywords",
};

/**
 * Keyword views that are pages of their own instead of views of Keywords: content gaps is Content opportunities →
 * Content gaps (D-318, lib/seo-workspace.ts CONTENT_GAPS_PATH).
 */
export const OWN_PAGE_KEYWORD_VIEWS: readonly View[] = ["gaps"];

/**
 * A group's views. `filters`: the Keywords page's query, so switching between keyword views keeps the person's filters
 * (keywordViewHref); the other groups' pages have no filters in common and open fresh.
 */
export function pageViews(group: ViewGroupId, filters?: string | URLSearchParams): PageView[] {
  switch (group) {
    case "keywords":
      return KEYWORD_VIEWS.filter((v) => !OWN_PAGE_KEYWORD_VIEWS.includes(v.id)).map((v) => ({ id: v.id, label: v.label, href: keywordViewHref(v.id, filters) }));
  }
}

/** Every group, for the tests and the user guide. */
export const VIEW_GROUPS = Object.keys(VIEW_GROUP_LABELS) as ViewGroupId[];
