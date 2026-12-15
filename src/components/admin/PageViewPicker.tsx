import { pageViews, VIEW_GROUP_LABELS, type ViewGroupId } from "@/lib/page-views";
import { PagePicker } from "./PagePicker";

/**
 * The view select of a page that is one of several views of a menu entry (lib/page-views.ts, D-312): the admin's page
 * picker (D-305) with the group's views. Server side, so a page can pass its query as `filters` (Keywords keeps the
 * person's filters across views). Nothing is drawn for a group of one view.
 */
export function PageViewPicker({ group, current, filters }: { group: ViewGroupId; current: string; filters?: string | URLSearchParams }) {
  const views = pageViews(group, filters instanceof URLSearchParams ? filters.toString() : filters);
  if (views.length < 2) return null;
  return <PagePicker label={VIEW_GROUP_LABELS[group]} options={views} current={current} />;
}
