import { describe, expect, it } from "vitest";
import { buildEvent, parseEvents, uidFor } from "@/lib/calendars/ics";
import { createState, oauthClient, oauthConfigured, readState } from "@/lib/calendars/oauth";
import { checkRemoteUrl } from "@/lib/calendars/providers/http";

/** iCalendar, OAuth state and address checks for the connected calendar (D-186, docs/CALENDARS.md). */

const TZ = "Asia/Kolkata";

describe("iCalendar events", () => {
  it("writes a timed event in UTC and reads it back in the editorial time zone with the item's id", () => {
    const text = buildEvent({ itemId: "item-1", title: "Helm, charts; and \\ backslashes", description: "Line one\nLine two", when: { date: "2026-12-20", time: "09:30" } }, uidFor("item-1"), new Date("2026-12-11T00:00:00Z"), TZ);
    expect(text).toContain("DTSTART:20261220T040000Z"); // 09:30 IST
    expect(text).toContain("DTEND:20261220T043000Z");
    expect(text).toContain("X-MOKS-ITEM-ID:item-1");
    expect(text.split("\r\n").every((l) => Buffer.byteLength(l, "utf8") <= 75)).toBe(true);
    const [ev] = parseEvents(text, TZ);
    expect(ev).toMatchObject({ uid: uidFor("item-1"), itemId: "item-1", title: "Helm, charts; and \\ backslashes", description: "Line one\nLine two", when: { date: "2026-12-20", time: "09:30" } });
  });

  it("writes an item without a time as an all-day event that keeps its date", () => {
    const text = buildEvent({ itemId: "i2", title: "All day", description: "", when: { date: "2026-12-31", time: null } }, "u2", new Date(), TZ);
    expect(text).toContain("DTSTART;VALUE=DATE:20261231");
    expect(text).toContain("DTEND;VALUE=DATE:20270101");
    expect(parseEvents(text, TZ)[0]!.when).toEqual({ date: "2026-12-31", time: null });
  });

  it("reads TZID and floating times, folded lines, and skips cancelled events and recurrence exceptions", () => {
    const feed = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:a@example.com",
      "DTSTART;TZID=Europe/London:20261220T090000",
      "SUMMARY:A long title that the server",
      "  folded onto two lines",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:b@example.com",
      "DTSTART:20261221T100000",
      "SUMMARY:Floating",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:c@example.com",
      "STATUS:CANCELLED",
      "DTSTART:20261222T100000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:d@example.com",
      "RECURRENCE-ID:20261223T100000Z",
      "DTSTART:20261223T110000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const evs = parseEvents(feed, TZ);
    expect(evs.map((e) => e.uid)).toEqual(["a@example.com", "b@example.com"]);
    expect(evs[0]).toMatchObject({ title: "A long title that the server folded onto two lines", when: { date: "2026-12-20", time: "14:30" }, itemId: null });
    expect(evs[1]!.when).toEqual({ date: "2026-12-21", time: "10:00" });
  });
});

describe("OAuth for calendars", () => {
  it("offers a provider only when its client ID and secret are set", () => {
    expect(oauthConfigured({})).toEqual({ google: false, microsoft: false });
    expect(oauthConfigured({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" })).toEqual({ google: true, microsoft: false });
    // A calendar-only client wins over the sign-in client, and needs its own secret.
    expect(oauthClient("google", { GOOGLE_CALENDAR_CLIENT_ID: "cal", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" })).toBeNull();
    expect(oauthClient("google", { GOOGLE_CALENDAR_CLIENT_ID: "cal", GOOGLE_CALENDAR_CLIENT_SECRET: "cs" })?.clientId).toBe("cal");
    const ms = oauthClient("microsoft", { MICROSOFT_CALENDAR_CLIENT_ID: "m", MICROSOFT_CALENDAR_CLIENT_SECRET: "s", MICROSOFT_CALENDAR_TENANT: "bad/tenant" });
    expect(ms?.authorizeUrl).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
  });

  it("accepts a state only for the admin who started it, unchanged and within 10 minutes", () => {
    const now = Date.now();
    const state = createState("google", "admin-1", now);
    expect(readState(state, "admin-1", now)?.provider).toBe("google");
    expect(readState(state, "admin-2", now)).toBeNull();
    expect(readState(state, "admin-1", now + 11 * 60_000)).toBeNull();
    const [payload, sig] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ provider: "microsoft", userId: "admin-1", nonce: "x", exp: now + 60_000 })).toString("base64url");
    expect(readState(`${forged}.${sig}`, "admin-1", now)).toBeNull();
    expect(readState(`${payload}.`, "admin-1", now)).toBeNull();
    expect(readState(null, "admin-1", now)).toBeNull();
  });
});

describe("calendar addresses an admin types", () => {
  it("allows public https (and webcal) and refuses http, credentials in the address and private hosts", () => {
    expect(checkRemoteUrl("webcal://example.com/cal.ics")).toBeInstanceOf(URL);
    expect((checkRemoteUrl("webcal://example.com/cal.ics") as URL).protocol).toBe("https:");
    expect(typeof checkRemoteUrl("http://example.com/cal.ics")).toBe("string");
    expect(typeof checkRemoteUrl("https://user:pw@example.com/cal.ics")).toBe("string");
    for (const host of ["127.0.0.1", "10.0.0.5", "192.168.1.2", "[::1]", "localhost", "db.internal", "printer.local"]) {
      expect(typeof checkRemoteUrl(`https://${host}/cal.ics`)).toBe("string");
    }
    expect(typeof checkRemoteUrl("not a url")).toBe("string");
  });
});
