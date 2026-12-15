import { redirect } from "next/navigation";
import { calendarPanelAddress, DISCOVERY_KEYS, LEGACY_DISCOVERY_KEYS } from "@/lib/editorial/calendar-address-keys";
import { discoveryAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * The old Editorial → Calendar → Discovery page (D-315). Phase 03 (D-342): Discovery activity and the funnel are a
 * panel of the one Calendar page. An address with older keys (the funnel's `days` / `run` / `ddays`, Discovery
 * activity's `activity…`) moves to the panel's keys; any other keeps its query, a selected run included.
 */
export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  if ([...LEGACY_DISCOVERY_KEYS, "days", "run"].some((k) => first(raw[k]))) redirect(discoveryAddress(raw));
  redirect(calendarPanelAddress(raw, first(raw[DISCOVERY_KEYS.run]) ? "run" : "discovery-activity"));
}
