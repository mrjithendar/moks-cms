import { redirect } from "next/navigation";
import { legacyEditorialSettingsAddress } from "@/lib/editorial-settings";
import type { SearchParams } from "../EditorialSettingsView";

export const dynamic = "force-dynamic";

/**
 * The old Editorial settings → Publishing page (D-319). Phase 03 (D-342): Editorial settings is one page again, so this
 * address opens it with the same query, the section this page started with open unless the query names another.
 */
export default async function PublishingSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  redirect(legacyEditorialSettingsAddress("publishing", await searchParams));
}
