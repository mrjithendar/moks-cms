import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { DiscoveryActivityView, loadDiscoveryActivity } from "@/components/editorial/DiscoveryActivity";
import { DiscoverySection, loadDiscoverySection } from "@/components/editorial/workspace/DiscoverySection";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { discoveryAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";
export const metadata = { title: "Discovery" };

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Editorial → Calendar → Discovery (D-315): Discovery activity (every discovery execution, D-309) and the Discovery
 * funnel (D-304) on a page of their own. An address with the funnel's old keys (`days`, `run`) moves to its keys.
 */
export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  if (first(raw.days) || first(raw.run)) redirect(discoveryAddress(raw));
  const query: Record<string, string | undefined> = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, first(v)]));
  const tz = editorialTimeZone();
  const [activity, funnel] = await Promise.all([loadDiscoveryActivity(query), loadDiscoverySection(raw)]);
  return (
    <>
      <AdminHeader title="Discovery" description="What each topic discovery run found and where its topics went." breadcrumbs={[{ href: "/admin/calendar", label: "Calendar" }]} />
      <DiscoveryActivityView data={activity} query={query} basePath="/admin/calendar/discovery" timeZone={tz} />
      <DiscoverySection data={funnel} raw={raw} timeZone={tz} />
    </>
  );
}
