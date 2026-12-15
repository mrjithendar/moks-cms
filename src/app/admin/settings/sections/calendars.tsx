import { ConnectedCalendars } from "@/components/calendars/ConnectedCalendars";
import { Alert } from "@/components/ui/form";
import { oauthConfigured } from "@/lib/calendars/oauth";
import { listConnections } from "@/lib/calendars/store";
import { log } from "@/lib/log";

/**
 * Settings → Integrations → Connected calendars (D-186; in Editorial settings until the admin redesign's clean-up,
 * D-310's follow-up). The calendars the editorial dates can live in: Google Calendar and Microsoft 365 sign in with
 * OAuth, an iCal (CalDAV) calendar with an app password, a .ics feed with none. Credentials are sealed in
 * `calendar_connection` (lib/calendars/store.ts) and never sent to the browser: the list carries only labels, accounts,
 * addresses and sync state. Editorial settings shows which calendar is in use and links here.
 */
export default async function CalendarsSection() {
  const connections = await listConnections().catch((err) => {
    log.warn("integrations: calendar connections failed", { err });
    return null;
  });
  if (!connections) return <Alert tone="error">The connected calendars could not be loaded. Reload the page to try again.</Alert>;
  return <ConnectedCalendars connections={connections} oauth={oauthConfigured()} />;
}
