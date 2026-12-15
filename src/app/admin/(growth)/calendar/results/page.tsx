import { redirect } from "next/navigation";
import { calendarPanelAddress, RESULTS_KEYS } from "@/lib/editorial/calendar-address-keys";
import { resultsAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * The old Editorial → Calendar → Results page (D-315). Phase 03 (D-342): Results is the Calendar's Performance summary
 * panel. An address with Results' oldest keys (before D-313) moves to its own keys; any other keeps its query.
 */
export default async function ResultsPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  if (Object.keys(RESULTS_KEYS).some((k) => first(raw[k]))) redirect(resultsAddress(raw));
  redirect(calendarPanelAddress(raw, "results"));
}
