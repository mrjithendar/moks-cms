import { redirect } from "next/navigation";
import { pipelineAddress } from "@/lib/editorial/legacy-calendar-addresses";

export const dynamic = "force-dynamic";

/**
 * Editorial → Pipeline is part of Editorial → Calendar (D-313): each item's pipeline is in its row details, and the
 * old group anchors (#attention, #review…) open the list's matching status filter.
 */
export default function PipelinePage() {
  redirect(pipelineAddress());
}
