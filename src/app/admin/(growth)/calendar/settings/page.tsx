import { EditorialSettingsView, type SearchParams } from "./EditorialSettingsView";

export const metadata = { title: "Editorial Settings" };
export const dynamic = "force-dynamic";

/**
 * Editorial → Editorial settings (D-310): General and Content Types since D-319; its sub-pages Discovery, Writing and
 * Publishing hold the other sections, and an address naming one of those is sent there (EditorialSettingsView).
 */
export default async function EditorialSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  return EditorialSettingsView({ page: "main", searchParams });
}
