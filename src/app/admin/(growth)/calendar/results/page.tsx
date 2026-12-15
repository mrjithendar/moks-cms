import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { loadResults, ResultsSection } from "@/components/editorial/workspace/ResultsSection";
import { RESULTS_KEYS } from "@/lib/editorial/calendar-address-keys";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { resultsAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";
export const metadata = { title: "Results" };

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Editorial → Calendar → Results (D-315): what each published calendar article achieved. An address with Results' old
 * keys (before D-313) moves to its own keys.
 */
export default async function ResultsPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  if (Object.keys(RESULTS_KEYS).some((k) => first(raw[k]))) redirect(resultsAddress(raw));
  const data = await loadResults(raw);
  return (
    <>
      <AdminHeader title="Results" description="Search Console and GA4 numbers for each published calendar article, against its topic score." breadcrumbs={[{ href: "/admin/calendar", label: "Calendar" }]} />
      <ResultsSection data={data} raw={raw} timeZone={editorialTimeZone()} />
    </>
  );
}
