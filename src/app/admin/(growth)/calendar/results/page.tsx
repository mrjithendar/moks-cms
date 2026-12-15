import { redirect } from "next/navigation";
import { resultsAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

/** Editorial → Results is a section of Editorial → Calendar (D-313): its address opens it with the same filters. */
export default async function ResultsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(resultsAddress(await searchParams));
}
