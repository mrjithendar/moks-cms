import { QualitySettingsCard } from "@/components/editorial/QualitySettingsCard";
import { getQualitySettings } from "@/lib/editorial/quality/settings";

/** Editorial → Editorial Settings → Writing → Quality Controls → Quality review (D-180): the quality gate before human review, and your limits. */
export default async function QualityReviewSection() {
  return <QualitySettingsCard initial={await getQualitySettings()} />;
}
