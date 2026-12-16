import { EditorialPublishingCard } from "@/components/editorial/EditorialPublishingCard";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getStoredEditorialSettings } from "@/lib/editorial/settings";

/** Editorial → Editorial Settings → Publishing → Publishing → Publishing policy and approval (the slots and limits are in Ranking and Scheduling → Publication slots and limits) (D-148): policy, pause, limits, times, preparation lead. */
export default async function EditorialPublishingSection() {
  return <EditorialPublishingCard initial={await getStoredEditorialSettings()} timeZone={editorialTimeZone()} />;
}
