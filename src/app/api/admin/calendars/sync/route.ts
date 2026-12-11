import { syncNow } from "@/lib/calendars/sync";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/calendars/sync — sync the editorial calendar with the connected calendar now (both ways; never publishes). */
export const POST = seoRoute("calendars-sync", { mutating: true, rate: { max: 6, windowSeconds: 60 } }, async (_req, ctx) => {
  const { connection, summary } = await syncNow();
  if (connection) await ctx.audit("calendars.sync", connection.id, { ...summary, errors: summary.errors.length });
  return json({ connected: Boolean(connection), summary });
});
