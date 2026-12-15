import { redirect } from "next/navigation";
import { settingsHref } from "@/lib/settings-areas";

export const dynamic = "force-dynamic";

/**
 * The connected calendar's old address (D-186): Integrations → Connected calendars since the admin redesign's clean-up
 * (Editorial settings before it). The query is kept.
 */
export default async function ConnectCalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string" && k !== "group" && k !== "section") q.set(k, v);
  const rest = q.toString();
  redirect(`${settingsHref("calendars")}${rest ? `&${rest}` : ""}`);
}
