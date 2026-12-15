import { EditorialSettingsView, type SearchParams } from "../EditorialSettingsView";

export const metadata = { title: "Writing settings" };
export const dynamic = "force-dynamic";

/** Editorial → Editorial settings → Writing (D-319): Content Writing, Research, Images and Quality Controls, drawn open. */
export default async function WritingSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  return EditorialSettingsView({ page: "writing", searchParams });
}
