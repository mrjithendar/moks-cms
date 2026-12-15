import { EditorialSettingsView, type SearchParams } from "./EditorialSettingsView";

export const metadata = { title: "Editorial Settings" };
export const dynamic = "force-dynamic";

/**
 * Editorial → Editorial settings (D-310): every editorial setting on one full-width, searchable page of expandable
 * sections (Phase 03, D-342; D-319's sub-pages Discovery, Writing and Publishing redirect here).
 */
export default async function EditorialSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  return EditorialSettingsView({ page: "main", searchParams });
}
