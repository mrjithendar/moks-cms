import { z } from "zod";
import { requestMlRun } from "@/lib/rag/client";
import { ragFailure, requireRag } from "@/lib/rag/ml";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ kinds: z.array(z.string().regex(/^[a-z_]{1,40}$/)).max(10).optional() });

/**
 * POST /api/admin/rag/models/run — { kinds? }: ask moks-rag to train now (rag-api POST /ml/run; empty = every model).
 * rag-api only records the request; its CronJob rag-ml-requests runs it within a minute. 202 when queued, 200 with
 * the request already waiting. Audit-logged as rag.ml.run.
 */
export const POST = seoRoute(
  "rag-models-run",
  { mutating: true, rate: { max: 6, windowSeconds: 3600 }, auditPrefix: "rag" },
  async (_req, ctx) => {
    const b = parse(body, ctx.body ?? {});
    const cfg = await requireRag();
    let out;
    try {
      out = await requestMlRun(cfg, b.kinds ?? [], { retries: 0 });
    } catch (error) {
      throw ragFailure(error);
    }
    await ctx.audit("ml.run", undefined, { runId: out.run.id, queued: out.queued, kinds: b.kinds?.length ? b.kinds : "all" });
    return json(out, out.queued ? 202 : 200);
  },
);
