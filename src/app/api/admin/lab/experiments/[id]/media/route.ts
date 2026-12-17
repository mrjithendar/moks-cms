import { z } from "zod";
import {
  approveAsset,
  approveInput,
  captureInput,
  chartBase,
  mediaView,
  quarantineAsset,
  quarantineInput,
  rebrandAsset,
  regenerateChart,
  regenerateInput,
  registerCapture,
  registerRender,
  renderInput,
  renderSummaryChart,
} from "@/lib/lab-experiments/media/service";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.discriminatedUnion("action", [
  captureInput.extend({ action: z.literal("capture") }),
  renderInput.extend({ action: z.literal("render") }),
  chartBase.extend({ action: z.literal("chart") }),
  approveInput.extend({ action: z.literal("approve") }),
  quarantineInput.extend({ action: z.literal("quarantine") }),
  regenerateInput.extend({ action: z.literal("regenerate") }),
  regenerateInput.extend({ action: z.literal("rebrand") }),
]);

/**
 * GET /api/admin/lab/experiments/:id/media — the experiment's screenshots, terminal captures, recordings, charts, clips
 * and GIFs, each with its run, revision, hash, timestamps, chart input, alt text, caption, safety findings, retention
 * and status (KAN-215, D-420). Bytes are not included (see …/media/:assetId).
 * POST `{action: "capture", …}` — records a capture the recipe runner made on the isolated automation display; unsafe
 * captures are recorded as quarantined without their bytes.
 * POST `{action: "render", …}` — records a clip or GIF a bounded FFmpeg job rendered offline (or its failure).
 * POST `{action: "chart", summaryId, metric, statistic, start, payload?}` — draws a chart from a validated summary after
 * checking every value against the raw records.
 * POST `{action: "approve", assetId, altText?, caption?}` — re-checks the asset and publishes its MOKS-Labs branded
 * copies to R2 (D-430); the unbranded master stays private.
 * POST `{action: "quarantine", assetId, reason}` — removes the public copies and keeps the source data.
 * POST `{action: "rebrand", assetId, reason}` — brands an approved asset again from its private master.
 * POST `{action: "regenerate", assetId, reason}` — draws a chart again from the current valid summary.
 */
export const GET = seoRoute<{ id: string }>("lab-media", { mutating: false, rate: { max: 60, windowSeconds: 600 } }, async (_req, _ctx, { id }) => json(await mediaView(id)));

export const POST = seoRoute<{ id: string }>("lab-media-write", { mutating: true, rate: { max: 60, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  // The services parse their own input again (strict), so the remaining fields are passed through as given.
  const { action, ...rest } = parse(body, ctx.body ?? {});
  switch (action) {
    case "capture":
      return json(await registerCapture(ctx.actor, id, rest as z.input<typeof captureInput>));
    case "render":
      return json(await registerRender(ctx.actor, id, rest as z.input<typeof renderInput>));
    case "chart":
      return json(await renderSummaryChart(ctx.actor, id, rest as z.input<typeof chartBase>));
    case "approve":
      return json({ asset: await approveAsset(ctx.actor, id, rest as z.input<typeof approveInput>) });
    case "quarantine":
      return json({ asset: await quarantineAsset(ctx.actor, id, rest as z.input<typeof quarantineInput>) });
    case "regenerate":
      return json(await regenerateChart(ctx.actor, id, rest as z.input<typeof regenerateInput>));
    case "rebrand":
      return json(await rebrandAsset(ctx.actor, id, rest as z.input<typeof regenerateInput>));
  }
});
