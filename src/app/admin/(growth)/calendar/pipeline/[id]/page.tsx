import { notFound, redirect } from "next/navigation";
import { qualityAddress } from "@/lib/editorial/legacy-calendar-addresses";
import { UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** An item's quality report is part of its Calendar row's details (D-314): its address opens that row. */
export default async function QualityReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  redirect(qualityAddress(id));
}
