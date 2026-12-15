import { ResearchChecksCard } from "@/components/editorial/ResearchChecksCard";
import { getResearchSettings } from "@/lib/editorial/research";

/** Editorial → Editorial Settings → Research → Research checks (D-152): the research gate's source minimums. */
export default async function ResearchChecksSection() {
  return <ResearchChecksCard initial={await getResearchSettings()} />;
}
