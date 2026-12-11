import { PRODUCTION_HOST, site } from "@/config/site";
import { addLocalDays, validTimeZone, zonedParts, zonedToUtc } from "../editorial/zoned";
import type { CalendarEvent, EventInput, EventWhen } from "./types";

/**
 * iCalendar (RFC 5545) for the CalDAV provider and the read-only .ics feeds (D-186): just what an editorial event
 * needs (UID, SUMMARY, DESCRIPTION, DTSTART/DTEND, X-MOKS-ITEM-ID). Times are written in UTC; read times may be UTC,
 * floating, or local to a TZID, and are turned into the editorial time zone.
 */

/** The editorial time zone (site.json `timeZone`). */
export const calendarZone = () => validTimeZone(site.timeZone) ?? "Asia/Kolkata";

/** Minutes an event with a time lasts (the calendar shows a slot; publishing itself is instant). */
export const EVENT_MINUTES = 30;

const escapeText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const unescapeText = (s: string) => s.replace(/\\n/gi, "\n").replace(/\\([\\;,])/g, "$1");

/** Fold a content line at 75 octets (RFC 5545 §3.1). */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest, "utf8") > 75) {
    let cut = 75;
    while (Buffer.byteLength(rest.slice(0, cut), "utf8") > 75) cut--;
    out.push(rest.slice(0, cut));
    rest = ` ${rest.slice(cut)}`;
  }
  out.push(rest);
  return out.join("\r\n");
}

const compact = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const dayCompact = (date: string) => date.replace(/-/g, "");
const nextDay = (date: string) => addLocalDays(date, 1);

/** The UID moks-cms gives the event of an item: stable, so writing it again replaces it. */
export const uidFor = (itemId: string) => `moks-${itemId}@${PRODUCTION_HOST || "localhost"}`;

/** One VEVENT (with its VCALENDAR) for an editorial item. */
export function buildEvent(input: EventInput, uid: string, now = new Date(), tz = calendarZone()): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//moks-cms//Editorial calendar//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${compact(now)}`];
  if (input.when.time) {
    const start = zonedToUtc(input.when.date, input.when.time, tz);
    lines.push(`DTSTART:${compact(start)}`, `DTEND:${compact(new Date(start.getTime() + EVENT_MINUTES * 60_000))}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${dayCompact(input.when.date)}`, `DTEND;VALUE=DATE:${dayCompact(nextDay(input.when.date))}`);
  }
  lines.push(`SUMMARY:${escapeText(input.title)}`, `DESCRIPTION:${escapeText(input.description)}`, `X-MOKS-ITEM-ID:${input.itemId}`, "TRANSP:TRANSPARENT", "END:VEVENT", "END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

type Prop = { name: string; params: Record<string, string>; value: string };

function unfold(text: string): string[] {
  return text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/).filter((l) => l.length > 0);
}

function parseLine(line: string): Prop | null {
  const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  if (colon < 0) return null;
  const [name = "", ...params] = line.slice(0, colon).split(";");
  return {
    name: name.toUpperCase(),
    params: Object.fromEntries(params.map((p) => { const i = p.indexOf("="); return [p.slice(0, i).toUpperCase(), p.slice(i + 1).replace(/^"|"$/g, "")]; })),
    value: line.slice(colon + 1),
  };
}

/** DTSTART as a day and time in the editorial time zone (all-day events keep their date and have no time). */
export function whenOf(p: Prop, tz = calendarZone()): EventWhen | null {
  const v = p.value.trim();
  const day = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (day || p.params.VALUE === "DATE") {
    const m = day ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    return m ? { date: `${m[1]}-${m[2]}-${m[3]}`, time: null } : null;
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const time = `${m[4]}:${m[5]}`;
  const at = m[7] ? new Date(`${date}T${time}:${m[6]}Z`) : zonedToUtc(date, time, validTimeZone(p.params.TZID) ?? tz);
  const local = zonedParts(at, tz);
  return { date: local.date, time: local.time };
}

/** Every VEVENT of an iCalendar text (recurring events: their first occurrence only; cancelled ones are skipped). */
export function parseEvents(text: string, tz = calendarZone()): (CalendarEvent & { uid: string })[] {
  const out: (CalendarEvent & { uid: string })[] = [];
  let cur: Prop[] | null = null;
  for (const line of unfold(text)) {
    const upper = line.toUpperCase();
    if (upper === "BEGIN:VEVENT") cur = [];
    else if (upper === "END:VEVENT") {
      if (cur) {
        const get = (n: string) => cur!.find((p) => p.name === n);
        const uid = get("UID")?.value.trim();
        const start = get("DTSTART");
        const when = start ? whenOf(start, tz) : null;
        const status = get("STATUS")?.value.trim().toUpperCase();
        if (uid && when && status !== "CANCELLED" && !get("RECURRENCE-ID")) {
          out.push({
            id: uid,
            uid,
            title: unescapeText(get("SUMMARY")?.value ?? "").trim(),
            description: unescapeText(get("DESCRIPTION")?.value ?? ""),
            when,
            itemId: get("X-MOKS-ITEM-ID")?.value.trim() || null,
            etag: null,
            url: get("URL")?.value.trim() || null,
          });
        }
      }
      cur = null;
    } else if (cur) {
      const p = parseLine(line);
      if (p) cur.push(p);
    }
  }
  return out;
}
