import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { loadReview, ReviewSection } from "@/components/editorial/workspace/ReviewSection";
import { reviewAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review queue" };

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** The queue's keys before D-314 (its tabs and filters). */
const OLD_KEYS = ["tab", "q", "status", "kind", "type", "priority", "age", "sort"];

/**
 * Editorial → Calendar → Review queue (D-315): drafts waiting for a person, with the Show filter in place of tabs.
 * An address with the queue's old keys moves to its keys. One draft's review (/admin/review/{id}) is its own page.
 */
export default async function ReviewPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const raw = await searchParams;
  if (OLD_KEYS.some((k) => first(raw[k]))) redirect(reviewAddress(raw));
  const data = await loadReview(raw);
  return (
    <>
      <AdminHeader title="Review queue" description="AI-drafted changes and articles waiting for you." breadcrumbs={[{ href: "/admin/calendar", label: "Calendar" }]} />
      <ReviewSection data={data} raw={raw} />
    </>
  );
}
