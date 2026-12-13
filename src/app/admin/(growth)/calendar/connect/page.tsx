import { redirect } from "next/navigation";
import { CALENDAR_SETTINGS_PATH } from "@/lib/settings-areas";

export const dynamic = "force-dynamic";

/** The connected calendar's old address (D-186): it is Editorial → Settings → Calendar & connections since D-211. */
export default async function ConnectCalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = new URLSearchParams({ group: "calendar" });
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string" && k !== "group") q.set(k, v);
  redirect(`${CALENDAR_SETTINGS_PATH}?${q.toString()}`);
}
