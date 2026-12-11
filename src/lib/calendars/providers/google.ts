import { addLocalDays, zonedParts, zonedToUtc } from "../../editorial/zoned";
import { calendarZone, EVENT_MINUTES } from "../ics";
import { CalendarProviderError, type CalendarEvent, type CalendarProvider, type EventInput, type RemoteCalendar } from "../types";
import { apiRequest, type TokenSource } from "./http";

/** Google Calendar API v3 (https://developers.google.com/calendar/api/v3/reference). */
const API = "https://www.googleapis.com/calendar/v3";

type GEvent = {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  etag?: string;
  htmlLink?: string;
  start?: { date?: string; dateTime?: string };
  extendedProperties?: { private?: Record<string, string> };
};

export function googleProvider(token: TokenSource, fetchImpl: typeof fetch = fetch, tz = calendarZone()): CalendarProvider {
  const call = <T>(method: string, path: string, body?: unknown) => apiRequest<T>(fetchImpl, token, "Google Calendar", method, `${API}${path}`, body);
  const enc = encodeURIComponent;

  const toEvent = (e: GEvent): CalendarEvent | null => {
    if (e.status === "cancelled" || !e.start) return null;
    let when: CalendarEvent["when"];
    if (e.start.date) when = { date: e.start.date, time: null };
    else if (e.start.dateTime) {
      const p = zonedParts(new Date(e.start.dateTime), tz);
      when = { date: p.date, time: p.time };
    } else return null;
    return { id: e.id, title: e.summary ?? "", description: e.description ?? "", when, itemId: e.extendedProperties?.private?.moksItemId ?? null, etag: e.etag ?? null, url: e.htmlLink ?? null };
  };

  const bodyOf = (input: EventInput) => {
    let start: Record<string, string>;
    let end: Record<string, string>;
    if (input.when.time) {
      const at = zonedToUtc(input.when.date, input.when.time, tz);
      start = { dateTime: at.toISOString(), timeZone: tz };
      end = { dateTime: new Date(at.getTime() + EVENT_MINUTES * 60_000).toISOString(), timeZone: tz };
    } else {
      start = { date: input.when.date };
      end = { date: addLocalDays(input.when.date, 1) };
    }
    return { summary: input.title, description: input.description, start, end, transparency: "transparent", extendedProperties: { private: { moksItemId: input.itemId } } };
  };

  return {
    kind: "google",
    async listCalendars() {
      const out: RemoteCalendar[] = [];
      let page: string | undefined;
      do {
        const r = await call<{ items?: { id: string; summary?: string; summaryOverride?: string; primary?: boolean; accessRole?: string }[]; nextPageToken?: string }>("GET", `/users/me/calendarList?maxResults=250${page ? `&pageToken=${enc(page)}` : ""}`);
        for (const c of r?.items ?? []) out.push({ id: c.id, name: c.summaryOverride || c.summary || c.id, primary: Boolean(c.primary), readOnly: !["owner", "writer"].includes(c.accessRole ?? "") });
        page = r?.nextPageToken;
      } while (page);
      return out;
    },
    async listEvents(calendarId, from, to) {
      const out: CalendarEvent[] = [];
      const q = new URLSearchParams({
        timeMin: zonedToUtc(from, "00:00", tz).toISOString(),
        timeMax: zonedToUtc(addLocalDays(to, 1), "00:00", tz).toISOString(),
        singleEvents: "true",
        maxResults: "250",
        orderBy: "startTime",
      });
      let page: string | undefined;
      do {
        if (page) q.set("pageToken", page);
        const r = await call<{ items?: GEvent[]; nextPageToken?: string }>("GET", `/calendars/${enc(calendarId)}/events?${q.toString()}`);
        for (const e of r?.items ?? []) {
          const ev = toEvent(e);
          if (ev) out.push(ev);
        }
        page = r?.nextPageToken;
      } while (page);
      return out;
    },
    async getEvent(calendarId, eventId) {
      try {
        const e = await call<GEvent>("GET", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
        return e ? toEvent(e) : null;
      } catch (err) {
        if (err instanceof CalendarProviderError && err.code === "not_found") return null;
        throw err;
      }
    },
    async putEvent(calendarId, input, eventId) {
      if (eventId) {
        try {
          const e = await call<GEvent>("PUT", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, bodyOf(input));
          const ev = e && toEvent(e);
          if (ev) return ev;
        } catch (err) {
          if (!(err instanceof CalendarProviderError && err.code === "not_found")) throw err;
        }
      }
      const e = await call<GEvent>("POST", `/calendars/${enc(calendarId)}/events`, bodyOf(input));
      const ev = e && toEvent(e);
      if (!ev) throw new CalendarProviderError("Google Calendar did not return the event it created.", "unavailable");
      return ev;
    },
    async deleteEvent(calendarId, eventId) {
      try {
        await call("DELETE", `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
      } catch (err) {
        if (!(err instanceof CalendarProviderError && err.code === "not_found")) throw err;
      }
    },
  };
}
