import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { loadPromotion, PromotionSection } from "@/components/editorial/workspace/PromotionSection";
import { promotionAddress } from "@/lib/editorial/legacy-calendar-addresses";
import { settingsHref } from "@/lib/settings-areas";

export const dynamic = "force-dynamic";
export const metadata = { title: "Promotion" };

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Editorial → Calendar → Promotion (D-315): where published articles are worth sharing, with the Show filter in place
 * of tabs. An address with the page's old keys (`tab`, `status`, `show`) moves to its keys.
 */
export default async function PromotionPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  // The Settings tab moved to Editorial → Editorial Settings → Publishing → Publishing → Promotion (2026-11-26).
  if (first(raw.tab) === "settings") redirect(settingsHref("promotion"));
  if (first(raw.tab) || first(raw.status) || first(raw.show)) redirect(promotionAddress(raw));
  const data = await loadPromotion(raw);
  return (
    <>
      <AdminHeader title="Promotion" description="Where each published article is worth sharing, with drafted posts. Nothing is posted automatically." breadcrumbs={[{ href: "/admin/calendar", label: "Calendar" }]} />
      <PromotionSection data={data} raw={raw} />
    </>
  );
}
