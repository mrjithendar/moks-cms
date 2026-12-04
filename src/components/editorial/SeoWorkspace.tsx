import type { ReactNode } from "react";
import { SEO_WORKSPACE_PARTS, seoWorkspaceItems, type SeoWorkspaceItemId } from "@/lib/seo-workspace";
import { CalendarViews } from "./CalendarViews";
import { WorkspaceLayout } from "./WorkspaceNav";

/**
 * The frame of every page of Editorial calendar → SEO (D-168): the calendar's tabs with SEO open, then the vertical list
 * of lib/seo-workspace.ts beside the page's content. Each page keeps its own header (above this) and its own filters
 * (inside it, as a filter bar, never another row of tabs). `filters`: the Keywords page's query, so switching views
 * keeps the filters.
 */
export function SeoWorkspace({ current, filters, children }: { current: SeoWorkspaceItemId; filters?: string | URLSearchParams; children: ReactNode }) {
  return (
    <>
      <CalendarViews current="seo" />
      <WorkspaceLayout label="SEO" parts={SEO_WORKSPACE_PARTS} items={seoWorkspaceItems(filters)} current={current}>
        {children}
      </WorkspaceLayout>
    </>
  );
}
