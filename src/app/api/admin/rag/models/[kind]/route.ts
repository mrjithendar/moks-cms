import { z } from "zod";
import { setMlOverride } from "@/lib/rag/client";
import { ragFailure, requireRag } from "@/lib/rag/ml";
import { json, parse, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const NAME = /^[a-z_]{1,40}$/;
const body = z.object({
  override: z.enum(["auto", "rule", "model"]),
  /** A collection, or "*" for every collection (the kind's own row). */
  collection: z.string().regex(/^(\*|[a-z_]{1,40})$/).default("*"),
});

/**
 * PUT /api/admin/rag/models/{kind} — { override: auto|rule|model, collection? }: what one of moks-rag's model kinds uses,
 * live, for one collection or every one (rag-api PUT /ml/models/{kind}; moks-rag docs/ML.md). Audit-logged as
 * rag.ml.override.
 */
export const PUT = seoRoute<{ kind: string }>(
  "rag-models-put",
  { mutating: true, rate: { max: 30, windowSeconds: 600 }, auditPrefix: "rag" },
  async (_req, ctx, { kind }) => {
    if (!NAME.test(kind)) throw new SeoApiError("Model not found.", 404, "not_found");
    const b = parse(body, ctx.body ?? {});
    const cfg = await requireRag();
    try {
      await setMlOverride(cfg, kind, b.override, b.collection, { retries: 0 });
    } catch (error) {
      throw ragFailure(error);
    }
    await ctx.audit("ml.override", `${kind}/${b.collection}`, { override: b.override });
    return json({ ok: true, kind, collection: b.collection, override: b.override });
  },
);
