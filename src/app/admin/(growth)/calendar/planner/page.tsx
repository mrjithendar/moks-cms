import { AdminHeader } from "@/components/admin/ui";
import { ConnectedCalendarSummary } from "@/components/calendars/ConnectedCalendarSummary";
import { WeeklyPlanner, type PlannerItem } from "@/components/editorial/workspace/WeeklyPlanner";
import { PlanDashboard } from "@/components/editorial/workspace/PlanDashboard";
import { getCategories } from "@/lib/categories";
import { activeConnection } from "@/lib/calendars/store";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { planDashboard } from "@/lib/editorial/plan-dashboard";
import { plannerRange } from "@/lib/editorial/planner-range";
import { sourceLabel } from "@/lib/editorial/source-labels";
import { getEditorialSettings } from "@/lib/editorial/settings";
import { plannerItems, STAGE_LABEL, todayInSiteZone } from "@/lib/editorial/workspace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plan" };

type SP = Record<string, string | undefined>;

/**
 * Editorial → Calendar → Plan (D-315; named Plan since D-330): the week or month of scheduled articles (D-306), on a page
 * of its own. Drag an item to another day (or use its Move button) to move it; an item opens its row on the Calendar list.
 * Topics are added from the Calendar page, not here (D-330). Under it, a dashboard of the planned and published items.
 */
export default async function PlannerPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const tz = editorialTimeZone();
  const today = todayInSiteZone();
  const view = sp.view === "month" ? "month" : "week";
  const anchor = sp.week && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? sp.week : today;
  const range = plannerRange(anchor, view, today);
  const [planner, settings, connection, categories] = await Promise.all([plannerItems(range.from, range.to), getEditorialSettings(), activeConnection(), getCategories().then((cs) => cs.map((c) => ({ slug: c.slug, label: c.label })))]);

  const rules = [
    settings.limits.perDay !== null ? `At most ${settings.limits.perDay} a day` : null,
    settings.limits.perWeek !== null ? `at most ${settings.limits.perWeek} a week` : null,
    settings.limits.minGapMinutes !== null ? `at least ${settings.limits.minGapMinutes} minutes apart` : null,
  ].filter(Boolean);
  const rulesText = `${rules.length ? `${rules.join(", ")}.` : "No publication limits are set."}${settings.requireApproval ? " A person approves each post before it is scheduled." : ""}`;

  const items: PlannerItem[] = planner
    .filter((r) => r.scheduledDate && r.calendarId)
    .map((r) => ({
      key: r.key,
      calendarId: r.calendarId!,
      title: r.title,
      date: r.scheduledDate!,
      time: r.scheduledTime,
      label: STAGE_LABEL[r.stage].label,
      tone: STAGE_LABEL[r.stage].tone,
      movable: r.movable,
      href: `/admin/calendar?status=all&open=${encodeURIComponent(r.key)}#row-${r.key.replace(":", "-")}`,
    }));

  const catLabel = (k: string) => categories.find((c) => c.slug === k)?.label ?? k;
  const dashboard = planDashboard(planner.filter((r) => r.calendarId), range.days.filter((d) => !d.outside).map((d) => d.date), today, { category: catLabel, source: sourceLabel });

  return (
    <>
      <AdminHeader title="Plan" description="Dated articles by week or month. Drag one to another day, or use its Move button, to change its date." breadcrumbs={[{ href: "/admin/calendar", label: "Calendar" }]} />
      <WeeklyPlanner view={view} days={range.days} items={items} title={range.title} query="" prev={range.prev} next={range.next} today={today} timeZone={tz} rules={rulesText} connection={<ConnectedCalendarSummary connection={connection} />} />
      <PlanDashboard data={dashboard} period={view} />
    </>
  );
}
