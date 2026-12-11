import { describe, expect, it, vi } from "vitest";
import { googleProvider } from "@/lib/calendars/providers/google";
import { caldavProvider } from "@/lib/calendars/providers/caldav";
import { icsFeedProvider } from "@/lib/calendars/providers/ics-feed";
import type { RawRequest } from "@/lib/calendars/providers/http";
import { CalendarProviderError } from "@/lib/calendars/types";

/**
 * The calendar providers against recorded shapes of their APIs' replies (D-186). Not run against real accounts:
 * docs/CALENDARS.md lists what is unverified.
 */

const TZ = "Asia/Kolkata";
const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Google Calendar", () => {
  it("lists writable calendars, writes an event with the item's id, and retries once with a fresh token after 401", async () => {
    const calls: { method: string; url: string; auth: string; body?: unknown }[] = [];
    const tokens = ["old", "new"];
    let tokenCalls = 0;
    const token = async (force?: boolean) => (force ? tokens[++tokenCalls] ?? "new" : tokens[tokenCalls]!);
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init?.method ?? "GET", url: String(url), auth, body });
      if (auth === "Bearer old") return json(401, { error: { message: "expired" } });
      if (String(url).includes("/calendarList")) {
        return json(200, { items: [{ id: "primary@x", summary: "Me", primary: true, accessRole: "owner" }, { id: "holidays", summary: "Holidays", accessRole: "reader" }] });
      }
      return json(200, { id: "ev1", summary: body.summary, start: body.start, etag: "\"1\"", extendedProperties: body.extendedProperties });
    }) as unknown as typeof fetch;
    const g = googleProvider(token, fetchImpl, TZ);

    expect(await g.listCalendars()).toEqual([
      { id: "primary@x", name: "Me", primary: true, readOnly: false },
      { id: "holidays", name: "Holidays", primary: false, readOnly: true },
    ]);
    expect(calls.map((c) => c.auth)).toEqual(["Bearer old", "Bearer new"]);

    const ev = await g.putEvent("primary@x", { itemId: "item-9", title: "Argo rollouts", description: "Planned", when: { date: "2026-12-20", time: "09:30" } });
    const post = calls.at(-1)!;
    expect(post.method).toBe("POST");
    expect(post.url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary%40x/events");
    expect(post.body).toMatchObject({ summary: "Argo rollouts", transparency: "transparent", start: { dateTime: "2026-12-20T04:00:00.000Z", timeZone: TZ }, extendedProperties: { private: { moksItemId: "item-9" } } });
    expect(ev).toMatchObject({ id: "ev1", itemId: "item-9", when: { date: "2026-12-20", time: "09:30" } });
  });

  it("creates the event again when the one it replaces was deleted, and treats a missing event as gone", async () => {
    const methods: string[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      methods.push(`${init?.method} ${new URL(String(url)).pathname}`);
      if (init?.method === "PUT" || init?.method === "DELETE" || init?.method === "GET") return json(404, { error: { message: "Not Found" } });
      const body = JSON.parse(String(init?.body));
      return json(200, { id: "ev2", summary: body.summary, start: body.start });
    }) as unknown as typeof fetch;
    const g = googleProvider(async () => "t", fetchImpl, TZ);
    const ev = await g.putEvent("cal", { itemId: "i", title: "All day", description: "", when: { date: "2026-12-31", time: null } }, "gone");
    expect(methods).toEqual(["PUT /calendar/v3/calendars/cal/events/gone", "POST /calendar/v3/calendars/cal/events"]);
    expect(ev.when).toEqual({ date: "2026-12-31", time: null });
    expect(await g.getEvent("cal", "gone")).toBeNull();
    await expect(g.deleteEvent("cal", "gone")).resolves.toBeUndefined();
  });

  it("reports a refused token as an auth problem without the token in the message", async () => {
    const g = googleProvider(async () => "secret-token", (async () => json(401, { error: { message: "Invalid Credentials" } })) as unknown as typeof fetch, TZ);
    const err = await g.listCalendars().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CalendarProviderError);
    expect((err as CalendarProviderError).code).toBe("auth");
    expect((err as Error).message).not.toContain("secret-token");
  });
});

describe("CalDAV", () => {
  const multistatus = (responses: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}</d:multistatus>`;

  it("finds calendars through the principal and its calendar home, and marks read-only ones", async () => {
    const seen: string[] = [];
    const request: RawRequest = async (url, init) => {
      seen.push(`${init.method} ${url}`);
      expect(init.headers?.Authorization).toBe(`Basic ${Buffer.from("me:app-pw").toString("base64")}`);
      if (url === "https://dav.example.com/" && init.headers?.Depth === "1") return { status: 207, headers: {}, body: multistatus("<d:response><d:href>/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>") };
      if (url === "https://dav.example.com/" && init.headers?.Depth === "0") return { status: 207, headers: {}, body: multistatus("<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/me/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>") };
      if (url === "https://dav.example.com/principals/me/") return { status: 207, headers: {}, body: multistatus("<d:response><d:href>/principals/me/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>/calendars/me/</d:href></c:calendar-home-set></d:prop></d:propstat></d:response>") };
      if (url === "https://dav.example.com/calendars/me/") {
        return {
          status: 207,
          headers: {},
          body: multistatus(
            "<d:response><d:href>/calendars/me/editorial/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Editorial</d:displayname><c:supported-calendar-component-set><c:comp name=\"VEVENT\"/></c:supported-calendar-component-set><d:current-user-privilege-set><d:privilege><d:write/></d:privilege></d:current-user-privilege-set></d:prop></d:propstat></d:response>" +
              "<d:response><d:href>/calendars/me/tasks/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Tasks</d:displayname><c:supported-calendar-component-set><c:comp name=\"VTODO\"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response>" +
              "<d:response><d:href>/calendars/me/shared/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Shared</d:displayname><d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set></d:prop></d:propstat></d:response>",
          ),
        };
      }
      return { status: 404, headers: {}, body: "" };
    };
    const cal = caldavProvider({ url: "https://dav.example.com/", username: "me", password: "app-pw" }, request, TZ);
    expect(await cal.listCalendars()).toEqual([
      { id: "https://dav.example.com/calendars/me/editorial/", name: "Editorial", primary: false, readOnly: false },
      { id: "https://dav.example.com/calendars/me/shared/", name: "Shared", primary: false, readOnly: true },
    ]);
  });

  it("creates an event with If-None-Match, replaces it at the same address, and reads it back by its address", async () => {
    const store = new Map<string, string>();
    const request: RawRequest = async (url, init) => {
      if (init.method === "PUT") {
        if (init.headers?.["If-None-Match"] === "*" && store.has(url)) return { status: 412, headers: {}, body: "" };
        store.set(url, init.body ?? "");
        return { status: 201, headers: { etag: "\"e1\"" }, body: "" };
      }
      if (init.method === "GET") return store.has(url) ? { status: 200, headers: { etag: "\"e1\"" }, body: store.get(url)! } : { status: 404, headers: {}, body: "" };
      if (init.method === "DELETE") return { status: store.delete(url) ? 204 : 404, headers: {}, body: "" };
      if (init.method === "REPORT") {
        const body = [...store.entries()].map(([href, ics]) => `<d:response><d:href>${new URL(href).pathname}</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag><c:calendar-data>${ics.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</c:calendar-data></d:prop></d:propstat></d:response>`).join("");
        return { status: 207, headers: {}, body: multistatus(body) };
      }
      return { status: 405, headers: {}, body: "" };
    };
    const calId = "https://dav.example.com/calendars/me/editorial/";
    const cal = caldavProvider({ url: "https://dav.example.com/", username: "me", password: "pw" }, request, TZ);
    const created = await cal.putEvent(calId, { itemId: "item-1", title: "First title", description: "d", when: { date: "2026-12-20", time: "10:00" } });
    expect(created.id).toMatch(/^https:\/\/dav\.example\.com\/calendars\/me\/editorial\/moks-item-1\.ics$/);
    const replaced = await cal.putEvent(calId, { itemId: "item-1", title: "Second title", description: "d", when: { date: "2026-12-21", time: null } }, created.id);
    expect(replaced.id).toBe(created.id);
    expect(store.size).toBe(1);
    const listed = await cal.listEvents(calId, "2026-12-01", "2026-12-31");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: created.id, itemId: "item-1", title: "Second title", when: { date: "2026-12-21", time: null } });
    await cal.deleteEvent(calId, created.id);
    expect(await cal.getEvent(calId, created.id)).toBeNull();
  });

  it("calls a refused password an auth problem and a refused write read only", async () => {
    const cal = caldavProvider({ url: "https://dav.example.com/", username: "me", password: "pw" }, async (_u, init) => ({ status: init.method === "PUT" ? 403 : 401, headers: {}, body: "" }), TZ);
    await expect(cal.listCalendars()).rejects.toMatchObject({ code: "auth" });
    await expect(cal.putEvent("https://dav.example.com/c/", { itemId: "i", title: "t", description: "", when: { date: "2026-12-20", time: null } })).rejects.toMatchObject({ code: "read_only" });
  });
});

describe(".ics feed", () => {
  it("reads events in the range and refuses to write", async () => {
    const feed = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART;VALUE=DATE:20261220\r\nSUMMARY:In range\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nDTSTART;VALUE=DATE:20270520\r\nSUMMARY:Later\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    const feedProvider = icsFeedProvider("https://example.com/cal.ics", "Feed", async () => ({ status: 200, headers: {}, body: feed }), TZ);
    expect((await feedProvider.listEvents("https://example.com/cal.ics", "2026-12-01", "2026-12-31")).map((e) => e.title)).toEqual(["In range"]);
    await expect(feedProvider.putEvent("x", { itemId: "i", title: "t", description: "", when: { date: "2026-12-20", time: null } })).rejects.toMatchObject({ code: "read_only" });
  });
});
