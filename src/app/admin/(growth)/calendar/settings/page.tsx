import { redirect } from "next/navigation";
import { settingsCategoryHref, settingsHref, settingsSection } from "@/lib/settings-areas";

/**
 * /admin/calendar/settings → Settings → Editorial calendar (D-149). The settings themselves live in the one Settings
 * area (D-106); this address is the calendar's own way in. `?section=<id>` opens that section.
 */
export default async function CalendarSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const section = (await searchParams).section;
  const id = typeof section === "string" ? section : "";
  redirect(id && settingsSection(id)?.category === "editorial" ? settingsHref(id) : settingsCategoryHref("editorial"));
}
