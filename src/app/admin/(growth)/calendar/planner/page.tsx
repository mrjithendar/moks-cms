import { redirect } from "next/navigation";
import { calendarPanelAddress } from "@/lib/editorial/calendar-address-keys";

export const dynamic = "force-dynamic";

type Raw = Record<string, string | string[] | undefined>;

/**
 * The old Editorial → Calendar → Plan page (D-315, D-330). Phase 03 (D-342): the planner is a panel of the one Calendar
 * page, so this address goes there with its week, view and every other key, the planner open.
 */
export default async function PlannerPage({ searchParams }: { searchParams: Promise<Raw> }) {
  redirect(calendarPanelAddress(await searchParams, "planner"));
}
