import Link from "next/link";
import type { Connection } from "@/lib/calendars/store";

/**
 * The line at the top of the editorial calendar (D-186): where the dates live now, with a link to Connected calendar.
 * Without a connected calendar the items still keep their dates here; nothing is lost, there is just no calendar view.
 */
export function ConnectedCalendarSummary({ connection }: { connection: Connection | null }) {
  if (!connection) {
    return (
      <span>
        No calendar is connected. The dates are kept with each item below; to see them in a calendar, <Link className="link" href="/admin/calendar/settings?group=calendar">connect Google Calendar, Microsoft 365 (Teams) or an iCal calendar</Link>.
      </span>
    );
  }
  return (
    <span>
      Dates live in <strong className="font-semibold text-fg">{connection.calendarName ?? connection.label}</strong> ({connection.providerLabel}
      {connection.account ? `, ${connection.account}` : ""}). Moving or deleting an event there changes the item here; a moved post waits for you to press Schedule.{" "}
      {connection.lastSyncError ? <span className="text-danger-strong">Last sync problem: {connection.lastSyncError}. </span> : null}
      <Link className="link" href="/admin/calendar/settings?group=calendar">Connected calendar</Link>
    </span>
  );
}
