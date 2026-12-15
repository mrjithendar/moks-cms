import { TopicValidationCard } from "@/components/editorial/TopicValidationCard";
import { getValidationSettings } from "@/lib/editorial/validation";

/** Editorial → Editorial Settings → Discovery → Topic Validation → Topic validation (D-161, D-178): the rules applied on top of the strategist's verdicts. */
export default async function TopicValidationSection() {
  return <TopicValidationCard initial={await getValidationSettings()} />;
}
