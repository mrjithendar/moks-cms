import { TopicValidationCard } from "@/components/editorial/TopicValidationCard";
import { getValidationSettings } from "@/lib/editorial/validation";

/** Editorial calendar → Settings → Topic validation (D-161): the quality gate before a topic is planned. */
export default async function TopicValidationSection() {
  return <TopicValidationCard initial={await getValidationSettings()} />;
}
