import { redirect } from "next/navigation";
import { reviewAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

/**
 * The review queue is a section of Editorial → Calendar (D-314): its address opens it with the same tab and filters.
 * One draft's review (/admin/review/{id}) stays its own page.
 */
export default async function ReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(reviewAddress(await searchParams));
}
