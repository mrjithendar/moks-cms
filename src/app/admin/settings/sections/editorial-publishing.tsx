import { EditorialPublishingCard } from "@/components/editorial/EditorialPublishingCard";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getEditorialSettings } from "@/lib/editorial/settings";

/** Editorial → Settings → Publishing & approval → Publishing and scheduling (D-148): policy, pause, limits, times, preparation lead. */
export default async function EditorialPublishingSection() {
  return <EditorialPublishingCard initial={await getEditorialSettings()} timeZone={editorialTimeZone()} />;
}
