import { EditorialSettingsView, type SearchParams } from "../EditorialSettingsView";

export const metadata = { title: "Discovery settings" };
export const dynamic = "force-dynamic";

/** Editorial → Editorial settings → Discovery (D-319): Content Sources, Topic Discovery, Topic Validation, and Ranking and Scheduling, drawn open. */
export default async function DiscoverySettingsPage({ searchParams }: { searchParams: SearchParams }) {
  return EditorialSettingsView({ page: "discovery", searchParams });
}
