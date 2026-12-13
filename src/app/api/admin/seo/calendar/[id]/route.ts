import { pushItemSoon } from "@/lib/calendars/sync";
import { removeFromCalendar } from "@/lib/editorial/calendar-delete";
import { patchSchema, updateItem } from "@/lib/seo-intel/calendar";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** PATCH /api/admin/seo/calendar/{id} — title, category, cluster, owner, brief, linked post. Dates go through /schedule. */
export const PATCH = seoRoute<{ id: string }>("calendar-patch", { mutating: true }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const change = await updateItem(id, parse(patchSchema, ctx.body));
  if (change.after.title !== undefined) pushItemSoon(id);
  await ctx.audit("calendar.update", id, change);
  return json(change.after);
});

/**
 * DELETE /api/admin/seo/calendar/{id} — move the item to the trash with its topic and its article, draft or published
 * (D-220, KAN-106; before it, D-203 dropped it and trashed only a never-live post). A post the calendar scheduled goes
 * back to draft first. Restore or delete for good from Topics → More → Trash or Posts → Trash.
 */
export const DELETE = seoRoute<{ id: string }>("calendar-delete", { mutating: true }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const removed = await removeFromCalendar(id, ctx.actor, "Item deleted from the calendar."); // also leaves the connected calendar
  await ctx.audit("calendar.delete", id, removed);
  return json({ deleted: true, ...removed });
});
