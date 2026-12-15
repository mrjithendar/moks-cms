import { redirect } from "next/navigation";
import { topicsAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

/** Editorial → Topics is part of Editorial → Calendar (D-313): its address opens the list with the same filter. */
export default async function TopicsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(topicsAddress(await searchParams));
}
