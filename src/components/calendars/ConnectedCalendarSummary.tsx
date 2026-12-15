import Link from "next/link";
import type { Connection } from "@/lib/calendars/store";
import { settingsHref } from "@/lib/settings-areas";

/**
 * Where the dates live now (D-186), with a link to Integrations → Connected calendars, where calendars are connected:
 * at the top of the editorial calendar and in Editorial settings.
 * Without a connected calendar the items still keep their dates here and on the planner (D-306).
 */
export function ConnectedCalendarSummary({ connection }: { connection: Connection | null }) {
  if (!connection) {
    return (
      <span>
        No calendar is connected. The dates are kept with each item here; to see them in your own calendar too, <Link className="link" href={settingsHref("calendars")}>connect Google Calendar, Microsoft 365 (Teams) or an iCal calendar</Link>.
      </span>
    );
  }
  return (
    <span>
      Dates live in <strong className="font-semibold text-fg">{connection.calendarName ?? connection.label}</strong> ({connection.providerLabel}
      {connection.account ? `, ${connection.account}` : ""}). Moving or deleting an event there changes the item here; a moved post waits for you to press Schedule.{" "}
      {connection.lastSyncError ? <span className="text-danger-strong">Last sync problem: {connection.lastSyncError}. </span> : null}
      <Link className="link" href={settingsHref("calendars")}>Connected calendars</Link>
    </span>
  );
}
