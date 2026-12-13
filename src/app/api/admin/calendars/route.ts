import { z } from "zod";
import { oauthConfigured } from "@/lib/calendars/oauth";
import { activeConnection, addCalDavConnection, addFeedConnection, listConnections } from "@/lib/calendars/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";
import { calendarCall } from "./errors";

export const dynamic = "force-dynamic";

/** GET /api/admin/calendars — connected calendars (never their credentials), the active one, and which sign-ins are set up. */
export const GET = seoRoute("calendars", {}, async () => {
  const [connections, active] = await Promise.all([listConnections(), activeConnection()]);
  return json({ connections, activeId: active?.id ?? null, oauth: oauthConfigured() });
});

const body = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("caldav"), url: z.string().trim().min(8).max(2000), username: z.string().trim().min(1).max(200), password: z.string().min(1).max(500), label: z.string().trim().max(120).optional() }),
  z.object({ provider: z.literal("ics"), url: z.string().trim().min(8).max(2000), label: z.string().trim().max(120).optional() }),
]);

/**
 * POST /api/admin/calendars — connect an iCal calendar: CalDAV { url, username, password (an app password) } or a
 * read-only .ics feed { url }. Google and Microsoft 365 connect through /oauth/start instead.
 */
export const POST = seoRoute("calendars-add", { mutating: true, rate: { max: 10, windowSeconds: 60 } }, async (_req, ctx) => {
  const b = parse(body, ctx.body);
  const id = await calendarCall(() => (b.provider === "caldav" ? addCalDavConnection(b, ctx.user.id) : addFeedConnection(b, ctx.user.id)));
  await ctx.audit("calendars.connect", id, { provider: b.provider, host: new URL(b.url.replace(/^webcals?:/i, "https:")).host });
  return json({ id }, 201);
});
