import { EditorialSettingsView, type SearchParams } from "../EditorialSettingsView";

export const metadata = { title: "Publishing settings" };
export const dynamic = "force-dynamic";

/** Editorial → Editorial settings → Publishing (D-319): Publishing, Comments and Editorial Notifications, drawn open. */
export default async function PublishingSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  return EditorialSettingsView({ page: "publishing", searchParams });
}
