import { redirect } from "next/navigation";
import { promotionAddress } from "@/lib/editorial/legacy-calendar-addresses";
import { settingsHref } from "@/lib/settings-areas";

export const dynamic = "force-dynamic";

/** Promotion is a section of Editorial → Calendar (D-314): its address opens it on the same list. */
export default async function PromotionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  // The Settings tab moved to Editorial → Editorial Settings → Publishing → Promotion (2026-11-26).
  if ((Array.isArray(sp.tab) ? sp.tab[0] : sp.tab) === "settings") redirect(settingsHref("promotion"));
  redirect(promotionAddress(sp));
}
