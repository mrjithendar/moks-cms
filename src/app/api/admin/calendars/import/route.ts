import { importSchema, recentImports, runImport } from "@/lib/calendars/import";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";
import { calendarCall } from "../errors";

export const dynamic = "force-dynamic";

/** GET /api/admin/calendars/import — the last imports that ran (previews are not listed). */
export const GET = seoRoute("calendars-imports", {}, async () => json({ imports: await recentImports() }));

/**
 * POST /api/admin/calendars/import { source, destinationId, from?, to?, addOtherEvents?, activate?, dryRun? } — copy
 * the editorial calendar from a source (the CMS items, a connected calendar or an .ics link) to a destination calendar.
 * dryRun (the default) returns the plan and writes nothing.
 */
export const POST = seoRoute("calendars-import", { mutating: true, rate: { max: 10, windowSeconds: 60 } }, async (_req, ctx) => {
  const input = parse(importSchema, ctx.body);
  const result = await calendarCall(() => runImport(input, ctx.user.id));
  if (!input.dryRun) await ctx.audit("calendars.import", input.destinationId, { source: input.source.kind, counts: result.counts, activated: result.activated });
  return json(result);
});
