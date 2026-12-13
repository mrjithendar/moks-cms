import { getWritingStatuses } from "@/lib/seo-intel/calendar";
import { json, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/seo/calendar/status?ids=uuid1,uuid2 — lightweight polling endpoint while the SEO agent is
 * researching and writing drafts. Avoids running table-wide reconciliation or loading the entire calendar.
 */
export const GET = seoRoute("calendar-status", {}, async (_req, ctx) => {
  const raw = ctx.query.get("ids") ?? "";
  const ids = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => UUID.test(s))
    .slice(0, 50);
  if (!ids.length) return json({ items: [] });
  return json({ items: await getWritingStatuses(ids) });
});
