import { permanentRedirect } from "next/navigation";
import { searchPerformanceAddress } from "@/lib/legacy-ai-addresses";

export const dynamic = "force-dynamic";

/**
 * SEO intelligence → Reports → Search performance is part of Overview → Search & traffic since D-334 (clicks by device
 * and country, pages gaining and losing clicks; its query lists are Keywords' views): its address opens Search &
 * traffic for good (308), the query string kept.
 */
export default async function SearchPerformancePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  permanentRedirect(searchPerformanceAddress(await searchParams));
}
