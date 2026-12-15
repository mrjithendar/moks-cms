import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { loadPromotion, PromotionSection, promotionViewLabel } from "@/components/editorial/workspace/PromotionSection";
import { promotionAddress } from "@/lib/editorial/legacy-calendar-addresses";
import { settingsHref } from "@/lib/settings-areas";

export const dynamic = "force-dynamic";
export const metadata = { title: "Promotion" };

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Editorial → Calendar → Promotion (D-315): where published articles are worth sharing. Which view it shows is the
 * address's `pshow` (Strategies when it has none), one of the menu's sub-items under Promotion since 2026-12-15, so
 * the page has no Show drop-down and no tabs; its title names the view. An address with the page's old keys (`tab`,
 * `status`, `show`) moves to its keys.
 */
export default async function PromotionPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  // The Settings tab moved to Editorial → Editorial Settings → Publishing → Publishing → Promotion (2026-11-26).
  if (first(raw.tab) === "settings") redirect(settingsHref("promotion"));
  if (first(raw.tab) || first(raw.status) || first(raw.show)) redirect(promotionAddress(raw));
  const data = await loadPromotion(raw);
  const breadcrumbs = [{ href: "/admin/calendar", label: "Calendar" }, ...(data.f.show === "strategies" ? [] : [{ href: "/admin/promotion", label: "Promotion" }])];
  return (
    <>
      <AdminHeader title={`Promotion · ${promotionViewLabel(data.f.show)}`} description="Where each published article is worth sharing, with drafted posts and ideas for new articles that already have an audience. Nothing is posted automatically." breadcrumbs={breadcrumbs} />
      <PromotionSection data={data} raw={raw} />
    </>
  );
}
