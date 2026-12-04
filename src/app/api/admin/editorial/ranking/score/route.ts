import { scoreCandidates } from "@/lib/editorial/ranking";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** POST /api/admin/editorial/ranking/score — score every open topic now with the saved weights (no selection, no LLM). */
export const POST = seoRoute("ranking-score", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async () => {
  const ranked = await scoreCandidates();
  return json({ scored: ranked.length, top: ranked.slice(0, 10).map((t) => ({ id: t.id, title: t.title, score: t.score.score, method: t.score.method })) });
});
