import { DraftImagesCard } from "@/components/editorial/DraftImagesCard";
import { getImagesSettings } from "@/lib/editorial/images";

/** Editorial → Editorial Settings → Writing → Images → Images in drafts (D-153): article images and infographics per calendar draft. */
export default async function DraftImagesSection() {
  return <DraftImagesCard initial={await getImagesSettings()} />;
}
