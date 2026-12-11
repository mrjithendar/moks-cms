import Link from "next/link";
import { AdminHeader } from "@/components/admin/ui";
import { ConnectedCalendars } from "@/components/calendars/ConnectedCalendars";
import { Alert } from "@/components/ui/form";
import { oauthConfigured } from "@/lib/calendars/oauth";
import { listConnections } from "@/lib/calendars/store";

export const metadata = { title: "Connected calendar" };
export const dynamic = "force-dynamic";

/**
 * Connected calendar (D-186): the admin chooses the calendar the editorial dates live in (Google Calendar, Microsoft 365
 * / Outlook, which Teams shows, or an iCal calendar over CalDAV), and imports from one calendar to another when they
 * switch. Admin-only through the (growth) layout.
 */
export default async function ConnectCalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const connections = await listConnections();
  return (
    <>
      <AdminHeader
        title="Connected calendar"
        description="Choose the calendar your editorial dates live in: Google Calendar, Microsoft 365 (Outlook / Teams) or an iCal calendar. Every dated item becomes an event there, and moving or deleting an event there changes the item here. Nothing is published from the calendar: a moved post waits for you to press Schedule."
        breadcrumbs={[{ href: "/admin/calendar", label: "Editorial calendar" }]}
        actions={<Link className="link text-sm" href="/admin/calendar">Back to the items</Link>}
      />
      <div className="grid gap-4">
        {sp.connected && <Alert tone="success">Connected. Now pick which calendar to use, then press Use for the editorial calendar.</Alert>}
        {sp.error && <Alert tone="error">{sp.error.slice(0, 200)}</Alert>}
        <ConnectedCalendars connections={connections} oauth={oauthConfigured()} />
      </div>
    </>
  );
}
