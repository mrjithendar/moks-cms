import { addLocalDays, zonedToUtc } from "../../editorial/zoned";
import { buildEvent, calendarZone, parseEvents, uidFor } from "../ics";
import { CalendarProviderError, type CalendarEvent, type CalendarProvider, type EventInput, type RemoteCalendar } from "../types";
import { guardedRequest, type RawRequest, type RawResponse } from "./http";

/**
 * iCal over CalDAV (RFC 4791): iCloud, Fastmail, Nextcloud, Radicale, Zoho and other servers that speak it. The admin
 * gives the server address, a user name and an app password. An event's id here is the absolute URL of its resource.
 */
export type CalDavAuth = { url: string; username: string; password: string };

const XML = { "Content-Type": "application/xml; charset=utf-8" };

/** The inner text of every element named `name`, whatever its namespace prefix. */
function tags(xml: string, name: string): string[] {
  const re = new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>)`, "gi");
  return [...xml.matchAll(re)].map((m) => m[1] ?? "");
}
const first = (xml: string, name: string) => tags(xml, name)[0];
const unxml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
const hrefIn = (xml: string | undefined) => (xml ? unxml(first(xml, "href") ?? "").trim() : "");

export function caldavProvider(auth: CalDavAuth, request: RawRequest = guardedRequest, tz = calendarZone()): CalendarProvider {
  const basic = `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString("base64")}`;
  const base = new URL(auth.url.replace(/^webcals?:\/\//i, "https://"));

  async function dav(method: string, url: string, body?: string, headers: Record<string, string> = {}): Promise<RawResponse> {
    const res = await request(url, { method, headers: { Authorization: basic, ...(body ? XML : {}), ...headers }, body });
    if (res.status === 401 || (res.status === 403 && !["PUT", "DELETE"].includes(method))) throw new CalendarProviderError(`The CalDAV server refused the user name or app password (${res.status}).`, "auth");
    return res;
  }
  const abs = (href: string, from: string | URL = base) => new URL(href, from).href;

  async function propfind(url: string, depth: "0" | "1", props: string): Promise<{ href: string; body: string }[]> {
    const res = await dav("PROPFIND", url, `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:x="http://apple.com/ns/ical/"><d:prop>${props}</d:prop></d:propfind>`, { Depth: depth });
    if (res.status === 404) return [];
    if (res.status !== 207) throw new CalendarProviderError(`The CalDAV server answered ${res.status} to PROPFIND.`, res.status >= 500 ? "unavailable" : "invalid");
    return tags(res.body, "response").map((r) => ({ href: abs(hrefIn(r), url), body: r }));
  }

  async function calendarsAt(url: string): Promise<RemoteCalendar[]> {
    const rows = await propfind(url, "1", "<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:current-user-privilege-set/>");
    return rows
      .filter((r) => /<(?:[\w-]+:)?calendar\b/i.test(first(r.body, "resourcetype") ?? ""))
      .filter((r) => {
        const comps = first(r.body, "supported-calendar-component-set");
        return !comps || /name="VEVENT"/i.test(comps);
      })
      .map((r) => {
        const privs = first(r.body, "current-user-privilege-set");
        return { id: r.href, name: unxml(first(r.body, "displayname") ?? "").trim() || decodeURIComponent(new URL(r.href).pathname.split("/").filter(Boolean).pop() ?? r.href), primary: false, readOnly: privs !== undefined && !/<(?:[\w-]+:)?(write|write-content|all)\b/i.test(privs) };
      });
  }

  async function report(collection: string, filter: string): Promise<CalendarEvent[]> {
    const res = await dav("REPORT", collection, `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">${filter}</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`, { Depth: "1" });
    if (res.status === 404) throw new CalendarProviderError("The CalDAV calendar no longer exists.", "not_found");
    if (res.status !== 207) throw new CalendarProviderError(`The CalDAV server answered ${res.status} to REPORT.`, res.status >= 500 ? "unavailable" : "invalid");
    const out: CalendarEvent[] = [];
    for (const r of tags(res.body, "response")) {
      const data = first(r, "calendar-data");
      if (!data) continue;
      const href = abs(hrefIn(r), collection);
      const etag = unxml(first(r, "getetag") ?? "").trim() || null;
      for (const e of parseEvents(unxml(data), tz)) out.push({ ...e, id: href, etag });
    }
    return out;
  }

  async function getEvent(_calendarId: string, eventId: string): Promise<CalendarEvent | null> {
    const res = await dav("GET", eventId);
    if (res.status === 404 || res.status === 410) return null;
    if (res.status !== 200) throw new CalendarProviderError(`The CalDAV server answered ${res.status} to GET.`, res.status >= 500 ? "unavailable" : "invalid");
    const e = parseEvents(res.body, tz)[0];
    return e ? { ...e, id: eventId, etag: res.headers.etag ?? null } : null;
  }

  return {
    kind: "caldav",
    async listCalendars() {
      let found = await calendarsAt(base.href);
      if (found.length) return found;
      // Discovery (RFC 6764 / RFC 4791 §6.2): the principal, then its calendar home.
      for (const start of [base.href, abs("/.well-known/caldav")]) {
        const p = await propfind(start, "0", "<d:current-user-principal/>").catch(() => []);
        const principal = p.map((r) => hrefIn(first(r.body, "current-user-principal"))).find(Boolean);
        if (!principal) continue;
        const h = await propfind(abs(principal, start), "0", "<c:calendar-home-set/>");
        const home = h.map((r) => hrefIn(first(r.body, "calendar-home-set"))).find(Boolean);
        if (!home) continue;
        found = await calendarsAt(abs(home, start));
        if (found.length) return found;
      }
      return [];
    },
    async listEvents(calendarId, from, to) {
      const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
      const start = stamp(zonedToUtc(from, "00:00", tz));
      const end = stamp(zonedToUtc(addLocalDays(to, 1), "00:00", tz));
      return report(calendarId, `<c:time-range start="${start}" end="${end}"/>`);
    },
    getEvent,
    async putEvent(calendarId, input: EventInput, eventId) {
      let href = eventId ?? null;
      let uid = uidFor(input.itemId);
      if (href) {
        const existing = await dav("GET", href);
        if (existing.status === 200) uid = parseEvents(existing.body, tz)[0]?.uid ?? uid;
        else if (existing.status === 404 || existing.status === 410) href = null;
        else throw new CalendarProviderError(`The CalDAV server answered ${existing.status} to GET.`, existing.status >= 500 ? "unavailable" : "invalid");
      }
      const target = href ?? abs(`${encodeURIComponent(uid.replace(/@.*/, ""))}.ics`, calendarId.endsWith("/") ? calendarId : `${calendarId}/`);
      const ics = buildEvent(input, uid, new Date(), tz);
      const res = await dav("PUT", target, ics, { "Content-Type": "text/calendar; charset=utf-8", ...(href ? {} : { "If-None-Match": "*" }) });
      if (res.status === 412 && !href) {
        // A resource with this name already exists (an earlier sync whose link was lost): replace it.
        const again = await dav("PUT", target, ics, { "Content-Type": "text/calendar; charset=utf-8" });
        if (![200, 201, 204].includes(again.status)) throw new CalendarProviderError(`The CalDAV server answered ${again.status} to PUT.`, again.status >= 500 ? "unavailable" : "invalid");
      } else if (res.status === 403 || res.status === 405) {
        throw new CalendarProviderError("This CalDAV calendar is read only.", "read_only");
      } else if (![200, 201, 204].includes(res.status)) {
        throw new CalendarProviderError(`The CalDAV server answered ${res.status} to PUT.`, res.status >= 500 ? "unavailable" : "invalid");
      }
      return { id: target, title: input.title, description: input.description, when: input.when, itemId: input.itemId, etag: res.headers.etag ?? null, url: null };
    },
    async deleteEvent(_calendarId, eventId) {
      const res = await dav("DELETE", eventId);
      if (res.status === 403 || res.status === 405) throw new CalendarProviderError("This CalDAV calendar is read only.", "read_only");
      if (![200, 202, 204, 404, 410].includes(res.status)) throw new CalendarProviderError(`The CalDAV server answered ${res.status} to DELETE.`, res.status >= 500 ? "unavailable" : "invalid");
    },
  };
}
