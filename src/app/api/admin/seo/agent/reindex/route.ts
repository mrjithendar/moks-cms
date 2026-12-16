import { z } from "zod";
import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { json, parse, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const body = z.object({ full: z.boolean().default(false), articleIds: z.array(z.string().uuid()).max(100).optional() });

/** POST /api/admin/seo/agent/reindex — starts reindex_flow, the article index's full rebuild (D-363: every post, or the articleIds named; `full` changes nothing, rag-api embeds only what changed). Admin only, rate-limited. */
export const POST = seoRoute("agent-reindex", { mutating: true, rate: { max: 6, windowSeconds: 3600 } }, async (_req, ctx) => {
  const b = parse(body, ctx.body ?? {});
  try {
    const r = await kickoff("reindex_flow", { full: b.full, ...(b.articleIds ? { article_ids: b.articleIds } : {}) }, { actor: ctx.actor.label });
    await ctx.audit("agent.reindex", undefined, { full: b.full, runId: r.run_id, existing: r.existing });
    return json(r, r.existing ? 200 : 202);
  } catch (e) {
    if (e instanceof AgentError) throw new SeoApiError(e.message, e.status === 429 || e.status === 409 ? e.status : 503, "agent");
    throw e;
  }
});
