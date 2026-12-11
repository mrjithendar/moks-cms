import { z } from "zod";
import { deleteConnection, getConnection, setActive, updateConnection } from "@/lib/calendars/store";
import { syncNow } from "@/lib/calendars/sync";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";
import { calendarCall } from "../errors";

export const dynamic = "force-dynamic";

const patch = z.object({
  label: z.string().trim().min(1).max(120).optional(),
  calendarId: z.string().trim().min(1).max(2000).optional(),
  calendarName: z.string().trim().max(200).optional(),
  createItems: z.boolean().optional(),
  /** true: the editorial calendar lives here from now on (the others stay connected); false: no calendar is used. */
  active: z.boolean().optional(),
});

/** PATCH /api/admin/calendars/{id} — pick the calendar, rename, turn "new events become items" on or off, make it the editorial calendar. */
export const PATCH = seoRoute<{ id: string }>("calendars-patch", { mutating: true }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("That calendar is not connected.", 404, "not_found");
  const p = parse(patch, ctx.body);
  const before = await getConnection(id);
  await calendarCall(async () => {
    await updateConnection(id, { label: p.label, calendarId: p.calendarId, calendarName: p.calendarName, createItems: p.createItems });
    if (p.active === true) await setActive(id);
    if (p.active === false && before?.active) await setActive(null);
  });
  await ctx.audit("calendars.update", id, { before: before && { calendarName: before.calendarName, active: before.active, createItems: before.createItems }, after: { calendarName: p.calendarName, active: p.active, createItems: p.createItems } });
  // A newly chosen calendar gets every dated item now, instead of at the worker's next round.
  const sync = p.active === true ? (await syncNow()).summary : null;
  return json({ connection: await getConnection(id), sync });
});

/** DELETE /api/admin/calendars/{id} — disconnect: the sign-in and links are forgotten; events already written stay in that calendar. */
export const DELETE = seoRoute<{ id: string }>("calendars-delete", { mutating: true }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("That calendar is not connected.", 404, "not_found");
  const before = await getConnection(id);
  await calendarCall(() => deleteConnection(id));
  await ctx.audit("calendars.disconnect", id, { provider: before?.provider ?? null, wasActive: before?.active ?? false });
  return json({ deleted: true });
});
