import { permanentRedirect } from "next/navigation";
import { visitorAnalyticsAddress } from "@/lib/legacy-ai-addresses";

export const dynamic = "force-dynamic";

/**
 * SEO intelligence → Reports → Visitor analytics is part of Overview → Search & traffic since D-341: the Visitors
 * section there has its filters (page, category, device, country), both trends and every landing page with engagement
 * time and views. Its address opens Search & traffic's Visitors section for good (308), the query string kept.
 */
export default async function VisitorAnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  permanentRedirect(visitorAnalyticsAddress(await searchParams));
}
