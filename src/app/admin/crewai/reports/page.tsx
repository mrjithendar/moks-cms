import { redirect } from "next/navigation";
import { crewaiReportsAddress } from "@/lib/legacy-ai-addresses";

export const dynamic = "force-dynamic";

/**
 * AI & automation → CrewAI reports is SEO intelligence → Reports since D-312 (one list of every report, same filters):
 * its address opens it there. New report (/admin/crewai/reports/new) and a report's own page stay where they are.
 */
export default async function CrewaiReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(crewaiReportsAddress(await searchParams));
}
