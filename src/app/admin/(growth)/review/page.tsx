import { redirect } from "next/navigation";
import { calendarPanelAddress } from "@/lib/editorial/calendar-address-keys";
import { reviewAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** The queue's keys before D-314 (its tabs and filters). */
const OLD_KEYS = ["tab", "q", "status", "kind", "type", "priority", "age", "sort"];

/**
 * The old Review page (D-315). Phase 03 (D-342): the review queue is a panel of the one Calendar page, so this address
 * (linked from notifications and mail) goes there, its filters kept; the queue's older keys move to its keys first.
 * One draft's review (/admin/review/{id}) is still its own page.
 */
export default async function ReviewPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  if (OLD_KEYS.some((k) => first(raw[k]))) redirect(reviewAddress(raw));
  redirect(calendarPanelAddress(raw, "review-queue"));
}
