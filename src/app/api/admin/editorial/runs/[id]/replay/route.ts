import { z } from "zod";
import { requestStageReplay, stageReplayView } from "@/lib/editorial/stage-checkpoints";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/editorial/runs/{id}/replay — the run's stage checkpoints (every attempt, invalidated ones included) and
 * its replay and reconciliation history (KAN-206, D-411). Admins only.
 */
export const GET = seoRoute<{ id: string }>("editorial-run-replay", { auditPrefix: "editorial" }, async (_req, _ctx, { id }) => json(await stageReplayView(id)));

/**
 * POST /api/admin/editorial/runs/{id}/replay — `{ stage, reason? }` replays one stage of an ended run: that stage and every
 * later one are invalidated (kept, never deleted), with their articles' Lab evidence, and audited as editorial.run.replay
 * in the same transaction; the agent then starts a new run in the same lineage that reuses the earlier stages. The
 * replayed stages save new content, so an earlier publication approval reads approval_stale and cannot publish it.
 * Admins only, same-origin, rate limited.
 */
export const POST = seoRoute<{ id: string }>(
  "editorial-run-replay",
  { mutating: true, rate: { max: 10, windowSeconds: 600 }, auditPrefix: "editorial" },
  async (_req, ctx, { id }) => {
    const b = parse(z.object({ stage: z.string().regex(/^[a-z0-9_.:-]{1,80}$/), reason: z.string().trim().max(300).default("") }), ctx.body ?? {});
    const r = await requestStageReplay(id, b, ctx.actor);
    return json(r, r.run ? 202 : 502);
  },
);
