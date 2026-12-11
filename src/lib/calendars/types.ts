/**
 * External calendars (D-186). The editorial calendar no longer has a calendar of its own: the admin connects one
 * calendar (Google Calendar, Microsoft 365 / Outlook, which is the calendar Teams shows, or an iCal calendar over
 * CalDAV) and every dated editorial item is an event there. The items themselves (brief, draft, pipeline state) stay
 * in seo_editorial_calendar, because the writing and publishing pipeline runs on them.
 *
 * A provider only knows how to read and write events of one calendar. Which item an event stands for is kept on both
 * sides: in calendar_event_link, and on the event itself (`itemId`: a private extended property on Google and
 * Microsoft, X-MOKS-ITEM-ID on CalDAV and iCal), so an event survives a lost link and an import can find it.
 */
export type ProviderKind = "google" | "microsoft" | "caldav" | "ics";

export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  google: "Google Calendar",
  microsoft: "Microsoft 365 (Outlook / Teams)",
  caldav: "iCal (CalDAV: iCloud, Fastmail, Nextcloud…)",
  ics: "iCal feed (.ics link, read only)",
};

/** A day (YYYY-MM-DD) and, unless the event lasts all day, a time (HH:MM, 24-hour) in the editorial time zone. */
export type EventWhen = { date: string; time: string | null };

export type CalendarEvent = {
  /** The provider's id of the event (Google/Microsoft event id; the CalDAV resource's UID). */
  id: string;
  title: string;
  description: string;
  when: EventWhen;
  /** The editorial item this event stands for, when it was written by moks-cms. */
  itemId: string | null;
  /** Version tag (ETag / change key), when the provider has one. */
  etag: string | null;
  /** A link that opens the event in the provider's web app, when there is one. */
  url: string | null;
};

/** What moks-cms writes: the item's title, a short description with a link back to the admin, its date and time. */
export type EventInput = { itemId: string; title: string; description: string; when: EventWhen };

export type RemoteCalendar = { id: string; name: string; primary: boolean; readOnly: boolean };

export interface CalendarProvider {
  readonly kind: ProviderKind;
  /** The calendars this account can see (the admin picks one). */
  listCalendars(): Promise<RemoteCalendar[]>;
  /** Events of `calendarId` that start between `from` and `to` (inclusive days, editorial time zone). */
  listEvents(calendarId: string, from: string, to: string): Promise<CalendarEvent[]>;
  /** One event, or null when it no longer exists. */
  getEvent(calendarId: string, eventId: string): Promise<CalendarEvent | null>;
  /** Create the event, or replace it when `eventId` is given. Returns the stored event. */
  putEvent(calendarId: string, input: EventInput, eventId?: string | null): Promise<CalendarEvent>;
  /** Delete the event; an event that is already gone is not an error. */
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
}

export class CalendarProviderError extends Error {
  constructor(
    message: string,
    /** auth: the connection must be made again; not_found; unavailable: try later; invalid: the request was refused. */
    readonly code: "auth" | "not_found" | "unavailable" | "invalid" | "read_only",
  ) {
    super(message);
  }
}
