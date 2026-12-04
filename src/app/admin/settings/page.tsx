import { redirect } from "next/navigation";
import { requireRole } from "@/lib/session";
import { DEFAULT_SETTINGS_CATEGORY, settingsCategoryHref } from "@/lib/settings-areas";

export const dynamic = "force-dynamic";

/**
 * Admin → Settings opens its first group, General (D-169). Until D-169 this address was an overview of every category
 * with a search; the search is in the workspace's navigation now, and `?q=` still fills it.
 */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  await requireRole("admin");
  const q = (await searchParams).q;
  const text = (Array.isArray(q) ? q[0] : q)?.slice(0, 100);
  redirect(`${settingsCategoryHref(DEFAULT_SETTINGS_CATEGORY)}${text ? `?q=${encodeURIComponent(text)}` : ""}`);
}
