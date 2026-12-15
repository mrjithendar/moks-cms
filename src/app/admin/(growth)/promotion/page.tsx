import { redirect } from "next/navigation";
import { calendarPanelAddress } from "@/lib/editorial/calendar-address-keys";
import { promotionAddress } from "@/lib/editorial/legacy-calendar-addresses";
import { settingsHref } from "@/lib/settings-areas";

export const dynamic = "force-dynamic";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * The old Promotion page (D-315). Phase 03 (D-342): Promotion is a panel of the one Calendar page, its view chosen in
 * the panel. An address with the page's old keys (`tab`, `status`, `show`) moves to its keys; any other keeps its query.
 */
export default async function PromotionPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  // The Settings tab moved to Editorial Settings → Promotion (2026-11-26).
  if (first(raw.tab) === "settings") redirect(settingsHref("promotion"));
  if (first(raw.tab) || first(raw.status) || first(raw.show)) redirect(promotionAddress(raw));
  redirect(calendarPanelAddress(raw, "promotion"));
}
