import { providerOf } from "@/lib/calendars/store";
import { json, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";
import { calendarCall } from "../../errors";

export const dynamic = "force-dynamic";

/** GET /api/admin/calendars/{id}/calendars — the calendars this account can see, to pick the one the editorial dates go to. */
export const GET = seoRoute<{ id: string }>("calendars-list-remote", { rate: { max: 30, windowSeconds: 60 } }, async (_req, _ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("That calendar is not connected.", 404, "not_found");
  const calendars = await calendarCall(async () => (await providerOf(id)).provider.listCalendars());
  return json({ calendars });
});
