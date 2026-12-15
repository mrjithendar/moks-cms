import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { DiscoveryActivityView, DiscoveryPeriodFilter, discoveryPeriodOf, loadDiscoveryActivity } from "@/components/editorial/DiscoveryActivity";
import { DiscoverySection, loadDiscoverySection } from "@/components/editorial/workspace/DiscoverySection";
import { LEGACY_DISCOVERY_KEYS } from "@/lib/editorial/calendar-address-keys";
import { resolveDiscoveryScope } from "@/lib/editorial/discovery-activity";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { discoveryAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";
export const metadata = { title: "Discovery" };

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const BASE = "/admin/calendar/discovery";

/**
 * Editorial → Calendar → Discovery (D-315): Discovery activity (every discovery execution, D-309) and the Discovery
 * funnel (D-304) on a page of their own, under one period at the top (Latest 10 by default, Today, This week, Last
 * week, This month, Last month or a custom range), so both sections and the Runs table cover the same runs. An address
 * with older keys (the funnel's `days` / `run` / `ddays`, Discovery activity's `activity…`) moves to the page's keys.
 */
export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  if ([...LEGACY_DISCOVERY_KEYS, "days", "run"].some((k) => first(raw[k]))) redirect(discoveryAddress(raw));
  const query: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, first(v)]));
  const tz = editorialTimeZone();
  const now = new Date();
  const period = discoveryPeriodOf(query, now, tz);
  const scope = await resolveDiscoveryScope(period, now);
  const [activity, funnel] = await Promise.all([loadDiscoveryActivity(query, { now, timeZone: tz, period, scope }), loadDiscoverySection(raw, { now, timeZone: tz, period, scope })]);
  return (
    <>
      <AdminHeader title="Discovery" description="What each topic discovery run found and where its topics went." breadcrumbs={[{ href: "/admin/calendar", label: "Calendar" }]} />
      <DiscoveryPeriodFilter period={period} query={query} basePath={BASE} />
      <DiscoveryActivityView data={activity} query={query} basePath={BASE} timeZone={tz} />
      <DiscoverySection data={funnel} raw={raw} timeZone={tz} />
    </>
  );
}
