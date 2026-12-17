import { z } from "zod";
import { analyseInput, analyseRaw, benchmarkView, invalidateInput, invalidateSummary, recordRaw, recordRawInput, regenerate, regenerateInput } from "@/lib/lab-experiments/benchmark/service";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.discriminatedUnion("action", [
  recordRawInput.extend({ action: z.literal("record") }),
  analyseInput.extend({ action: z.literal("analyse") }),
  invalidateInput.extend({ action: z.literal("invalidate") }),
  regenerateInput.extend({ action: z.literal("regenerate") }),
]);

/**
 * GET /api/admin/lab/experiments/:id/benchmark — the experiment's stored raw result sets (digest, record count) and every
 * summary with its analysis version and status (KAN-214, D-419).
 * POST `{action: "record", runId, records, build}` — stores a run's raw records once (append-only, idempotent on digest).
 * POST `{action: "analyse", rawId, pricing?}` — summarises a raw set with the current analysis version; prices are only
 * used when supplied with their source and date, never invented.
 * POST `{action: "invalidate", summaryId, reason}` — marks a wrong summary invalidated, keeping it and the raw records.
 * POST `{action: "regenerate", rawId, reason}` — invalidates the raw set's summaries and summarises it again with the
 * last validated analysis version (the rollback path).
 */
export const GET = seoRoute<{ id: string }>("lab-benchmark", { mutating: false, rate: { max: 60, windowSeconds: 600 } }, async (_req, _ctx, { id }) => json(await benchmarkView(id)));

export const POST = seoRoute<{ id: string }>("lab-benchmark-write", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  // The services parse their own input again (strict), so the remaining fields are passed through as given.
  const { action, ...rest } = parse(body, ctx.body ?? {});
  switch (action) {
    case "record":
      return json(await recordRaw(ctx.actor, id, rest as z.input<typeof recordRawInput>));
    case "analyse":
      return json(await analyseRaw(ctx.actor, id, rest as z.input<typeof analyseInput>));
    case "invalidate":
      return json({ summary: await invalidateSummary(ctx.actor, id, rest as z.input<typeof invalidateInput>) });
    case "regenerate":
      return json(await regenerate(ctx.actor, id, rest as z.input<typeof regenerateInput>));
  }
});
