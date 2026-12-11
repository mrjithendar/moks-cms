import { addLocalDays, zonedParts, zonedToUtc } from "../../editorial/zoned";
import { calendarZone, EVENT_MINUTES } from "../ics";
import { CalendarProviderError, type CalendarEvent, type CalendarProvider, type EventInput, type RemoteCalendar } from "../types";
import { apiRequest, type TokenSource } from "./http";

/**
 * Microsoft Graph (https://learn.microsoft.com/graph/api/resources/event). This is the calendar of a Microsoft 365 or
 * Outlook account, which is the calendar Teams shows, so a Teams user connects here.
 */
const API = "https://graph.microsoft.com/v1.0";
/** A private named property in the PS_PUBLIC_STRINGS set: the editorial item an event stands for. */
export const ITEM_PROP = "String {00020329-0000-0000-C000-000000000046} Name moksItemId";

type MEvent = {
  id: string;
  subject?: string;
  body?: { content?: string; contentType?: string };
  bodyPreview?: string;
  start?: { dateTime: string; timeZone?: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
  webLink?: string;
  changeKey?: string;
  singleValueExtendedProperties?: { id: string; value: string }[];
};

const expand = `$expand=${encodeURIComponent(`singleValueExtendedProperties($filter=id eq '${ITEM_PROP}')`)}`;
const UTC = { Prefer: 'outlook.timezone="UTC", outlook.body-content-type="text"' };

export function microsoftProvider(token: TokenSource, fetchImpl: typeof fetch = fetch, tz = calendarZone()): CalendarProvider {
  const call = <T>(method: string, pathOrUrl: string, body?: unknown) =>
    apiRequest<T>(fetchImpl, token, "Microsoft 365", method, pathOrUrl.startsWith("https://") ? pathOrUrl : `${API}${pathOrUrl}`, body, UTC);
  const enc = encodeURIComponent;

  const toEvent = (e: MEvent): CalendarEvent | null => {
    if (e.isCancelled || !e.start?.dateTime) return null;
    let when: CalendarEvent["when"];
    // An all-day event starts at midnight of its own day; it is not moved between zones.
    if (e.isAllDay) when = { date: e.start.dateTime.slice(0, 10), time: null };
    else {
      const p = zonedParts(new Date(`${e.start.dateTime.replace(/(\.\d{3})\d*$/, "$1")}Z`), tz);
      when = { date: p.date, time: p.time };
    }
    const itemId = e.singleValueExtendedProperties?.find((p) => p.id.toLowerCase() === ITEM_PROP.toLowerCase())?.value ?? null;
    return { id: e.id, title: e.subject ?? "", description: e.body?.content ?? e.bodyPreview ?? "", when, itemId, etag: e.changeKey ?? null, url: e.webLink ?? null };
  };

  const bodyOf = (input: EventInput) => {
    let times: Record<string, unknown>;
    if (input.when.time) {
      const at = zonedToUtc(input.when.date, input.when.time, tz);
      const iso = (d: Date) => d.toISOString().slice(0, 19);
      times = { isAllDay: false, start: { dateTime: iso(at), timeZone: "UTC" }, end: { dateTime: iso(new Date(at.getTime() + EVENT_MINUTES * 60_000)), timeZone: "UTC" } };
    } else {
      times = { isAllDay: true, start: { dateTime: `${input.when.date}T00:00:00`, timeZone: "UTC" }, end: { dateTime: `${addLocalDays(input.when.date, 1)}T00:00:00`, timeZone: "UTC" } };
    }
    return {
      subject: input.title,
      body: { contentType: "text", content: input.description },
      ...times,
      showAs: "free",
      isReminderOn: false,
      singleValueExtendedProperties: [{ id: ITEM_PROP, value: input.itemId }],
    };
  };

  async function getEvent(_calendarId: string, eventId: string) {
    try {
      const e = await call<MEvent>("GET", `/me/events/${enc(eventId)}?${expand}`);
      return e ? toEvent(e) : null;
    } catch (err) {
      if (err instanceof CalendarProviderError && err.code === "not_found") return null;
      throw err;
    }
  }

  return {
    kind: "microsoft",
    async listCalendars() {
      const out: RemoteCalendar[] = [];
      let next: string | undefined = `/me/calendars?$select=id,name,isDefaultCalendar,canEdit&$top=100`;
      while (next) {
        const r: { value?: { id: string; name?: string; isDefaultCalendar?: boolean; canEdit?: boolean }[]; "@odata.nextLink"?: string } | null = await call("GET", next);
        for (const c of r?.value ?? []) out.push({ id: c.id, name: c.name || c.id, primary: Boolean(c.isDefaultCalendar), readOnly: c.canEdit === false });
        next = r?.["@odata.nextLink"];
      }
      return out;
    },
    async listEvents(calendarId, from, to) {
      const out: CalendarEvent[] = [];
      const q = `startDateTime=${enc(zonedToUtc(from, "00:00", tz).toISOString())}&endDateTime=${enc(zonedToUtc(addLocalDays(to, 1), "00:00", tz).toISOString())}&$top=100&${expand}`;
      let next: string | undefined = `/me/calendars/${enc(calendarId)}/calendarView?${q}`;
      while (next) {
        const r: { value?: MEvent[]; "@odata.nextLink"?: string } | null = await call("GET", next);
        for (const e of r?.value ?? []) {
          const ev = toEvent(e);
          if (ev) out.push(ev);
        }
        next = r?.["@odata.nextLink"];
      }
      return out;
    },
    getEvent,
    async putEvent(calendarId, input, eventId) {
      if (eventId) {
        try {
          await call("PATCH", `/me/events/${enc(eventId)}`, bodyOf(input));
          const ev = await getEvent(calendarId, eventId);
          if (ev) return ev;
        } catch (err) {
          if (!(err instanceof CalendarProviderError && err.code === "not_found")) throw err;
        }
      }
      const e = await call<MEvent>("POST", `/me/calendars/${enc(calendarId)}/events`, bodyOf(input));
      const ev = e && toEvent({ ...e, singleValueExtendedProperties: e.singleValueExtendedProperties ?? [{ id: ITEM_PROP, value: input.itemId }] });
      if (!ev) throw new CalendarProviderError("Microsoft 365 did not return the event it created.", "unavailable");
      return ev;
    },
    async deleteEvent(_calendarId, eventId) {
      try {
        await call("DELETE", `/me/events/${enc(eventId)}`);
      } catch (err) {
        if (!(err instanceof CalendarProviderError && err.code === "not_found")) throw err;
      }
    },
  };
}
