import { pushItemSoon } from "@/lib/calendars/sync";
import { deleteCalendarItem } from "@/lib/editorial/calendar-delete";
import { patchSchema, updateItem } from "@/lib/seo-intel/calendar";
import { holdScheduledPost } from "@/lib/seo-intel/calendar-schedule";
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
 * DELETE /api/admin/seo/calendar/{id} — remove the item from the calendar (hidden, so the suggestion engine does not
 * add it again). What belongs to it goes too (D-203, KAN-56): its open drafts are closed and its post goes to the trash
 * (restorable), unless that post is or was live. A post the calendar scheduled goes back to draft first.
 */
export const DELETE = seoRoute<{ id: string }>("calendar-delete", { mutating: true }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const unscheduled = await holdScheduledPost(id, ctx.actor, "Item deleted from the calendar.");
  const removed = await deleteCalendarItem(id, ctx.actor);
  pushItemSoon(id); // removes its event from the connected calendar
  await ctx.audit("calendar.delete", id, { unscheduled, ...removed });
  return json({ deleted: true, unscheduled, ...removed });
});
