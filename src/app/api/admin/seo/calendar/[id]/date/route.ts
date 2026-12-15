import { z } from "zod";
import { pushItemSoon } from "@/lib/calendars/sync";
import { moveItemDate } from "@/lib/editorial/move-date";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";
import { isDay } from "@/lib/seo-intel/sqlutil";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/seo/calendar/{id}/date { date } — Calendar → weekly planner, an item dragged to another day (D-305).
 * Changes the planned date only: never schedules, publishes or starts a draft. Refused for an item whose post is
 * scheduled or live, for a past day and for a day the publishing limits leave no room on (lib/editorial/move-date.ts).
 */
export const POST = seoRoute<{ id: string }>("calendar-date", { mutating: true, rate: { max: 60, windowSeconds: 60 } }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Calendar item not found.", 404, "not_found");
  const b = parse(z.object({ date: z.string().refine(isDay, "Use YYYY-MM-DD") }), ctx.body ?? {});
  const r = await moveItemDate(id, b.date, ctx.actor);
  pushItemSoon(id);
  await ctx.audit("calendar.move_date", id, { from: r.from ?? null, to: r.date });
  return json({ ok: true, date: r.date, time: r.time });
});
