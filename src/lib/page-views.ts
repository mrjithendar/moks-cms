/**
 * SEO Intelligence and AI & Automation (D-312, spec sections 10 and 11): pages that show one resource in different
 * ways are views of one menu entry, picked with one select above the page (components/admin/PageViewPicker.tsx, the
 * page picker of D-305), never a row of tabs or a second sidebar. This file is every group of views, in order. Each
 * view keeps its own address, so old links and bookmarks still open it, and the menu needs only a group's first page.
 *
 * - Keywords: the views of the keyword report (`/admin/keywords?view=`), the filters kept when switching.
 * - Content opportunities: recommendations and content gaps.
 * - Site audit: technical health, content audit and page insights.
 * - Reports: the reports library and the three dashboards (search, visitors, content).
 * - AI settings: the AI & SEO settings and the AI records that are set once (categories, import & export, ML models,
 *   the article index).
 *
 * Pure (the keyword view type is a type import), so pages and tests share it.
 */

import type { View } from "./seo-intel/keywords";
import { KEYWORD_VIEWS, keywordViewHref } from "./seo-workspace";
import { settingsCategoryHref } from "./settings-areas";

export type ViewGroupId = "keywords" | "opportunities" | "site-audit" | "reports" | "ai-settings";
export type PageView = { id: string; label: string; href: string };

/** The select's label: the menu entry the views belong to. */
export const VIEW_GROUP_LABELS: Record<ViewGroupId, string> = {
  keywords: "Keywords",
  opportunities: "Content opportunities",
  "site-audit": "Site audit",
  reports: "Reports",
  "ai-settings": "AI settings",
};

/** Keyword views that open as Content opportunities instead of Keywords (they are content to write, not queries). */
const OPPORTUNITY_KEYWORD_VIEWS: readonly View[] = ["gaps"];

/** The group a keyword view belongs to. */
export function keywordViewGroup(view: View): ViewGroupId {
  return OPPORTUNITY_KEYWORD_VIEWS.includes(view) ? "opportunities" : "keywords";
}

/**
 * A group's views. `filters`: the Keywords page's query, so switching between keyword views keeps the person's filters
 * (keywordViewHref); the other groups' pages have no filters in common and open fresh.
 */
export function pageViews(group: ViewGroupId, filters?: string | URLSearchParams): PageView[] {
  switch (group) {
    case "keywords":
      return KEYWORD_VIEWS.filter((v) => keywordViewGroup(v.id) === "keywords").map((v) => ({ id: v.id, label: v.label, href: keywordViewHref(v.id, filters) }));
    case "opportunities":
      return [
        { id: "recommendations", label: "Recommendations", href: "/admin/recommendations" },
        { id: "gaps", label: "Content gaps", href: keywordViewHref("gaps") },
      ];
    case "site-audit":
      return [
        { id: "technical", label: "Technical health", href: "/admin/technical" },
        { id: "content-audit", label: "Content audit", href: "/admin/content-audit" },
        { id: "page-insights", label: "Page insights", href: "/admin/page-insights" },
      ];
    case "reports":
      return [
        { id: "reports", label: "Reports", href: "/admin/reports" },
        { id: "search", label: "Search performance", href: "/admin/search" },
        { id: "analytics", label: "Visitor analytics", href: "/admin/analytics" },
        { id: "content-analytics", label: "Content analytics", href: "/admin/content/analytics" },
      ];
    case "ai-settings":
      return [
        { id: "settings", label: "AI & SEO settings", href: settingsCategoryHref("ai-seo") },
        { id: "categories", label: "Categories", href: "/admin/crewai/categories" },
        { id: "config", label: "Import & export", href: "/admin/crewai/config" },
        { id: "models", label: "ML models", href: "/admin/models" },
        { id: "article-index", label: "Article index", href: "/admin/article-index" },
      ];
  }
}

/** Every group, for the tests and the user guide. */
export const VIEW_GROUPS = Object.keys(VIEW_GROUP_LABELS) as ViewGroupId[];
