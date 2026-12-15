import { redirect } from "next/navigation";
import { discoveryAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

/** Editorial → Topic discovery is part of Editorial → Calendar (D-314): its address opens the Discovery funnel there. */
export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(discoveryAddress(await searchParams));
}
