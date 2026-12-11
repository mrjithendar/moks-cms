import { calendarZone, parseEvents } from "../ics";
import { CalendarProviderError, type CalendarEvent, type CalendarProvider } from "../types";
import { checkRemoteUrl, guardedRequest, type RawRequest } from "./http";

/**
 * A published iCal feed (an .ics or webcal:// link, such as a Google or Outlook "secret address in iCal format"). Read
 * only: it can be the source of an import, and it can be connected to show its events, but nothing is written to it.
 */
export function icsFeedProvider(feedUrl: string, name = "iCal feed", request: RawRequest = guardedRequest, tz = calendarZone()): CalendarProvider {
  const checked = checkRemoteUrl(feedUrl);
  const url = typeof checked === "string" ? null : checked.href;
  const readOnly = () => Promise.reject(new CalendarProviderError("An .ics feed is read only. Connect the calendar itself (Google, Microsoft 365 or CalDAV) to write to it.", "read_only"));

  async function all(): Promise<CalendarEvent[]> {
    if (!url) throw new CalendarProviderError(typeof checked === "string" ? checked : "Bad feed address.", "invalid");
    const res = await request(url, { method: "GET", headers: { Accept: "text/calendar, text/plain;q=0.5" } });
    if (res.status === 401 || res.status === 403) throw new CalendarProviderError(`The feed refused access (${res.status}). Check the link is the private iCal address.`, "auth");
    if (res.status === 404 || res.status === 410) throw new CalendarProviderError("The feed no longer exists.", "not_found");
    if (res.status !== 200) throw new CalendarProviderError(`The feed answered ${res.status}.`, res.status >= 500 ? "unavailable" : "invalid");
    if (!/BEGIN:VCALENDAR/i.test(res.body)) throw new CalendarProviderError("That link did not return an iCal (.ics) calendar.", "invalid");
    return parseEvents(res.body, tz).map((e): CalendarEvent => ({ id: e.id, title: e.title, description: e.description, when: e.when, itemId: e.itemId, etag: e.etag, url: e.url }));
  }

  return {
    kind: "ics",
    async listCalendars() {
      return url ? [{ id: url, name, primary: true, readOnly: true }] : [];
    },
    async listEvents(_calendarId, from, to) {
      return (await all()).filter((e) => e.when.date >= from && e.when.date <= to);
    },
    async getEvent(_calendarId, eventId) {
      return (await all()).find((e) => e.id === eventId) ?? null;
    },
    putEvent: readOnly,
    deleteEvent: readOnly,
  };
}
