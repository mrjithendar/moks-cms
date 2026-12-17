import { runtimeEnv } from "@/lib/runtime-env";
import { learningConfig } from "@/lib/lab-learning/config";
import { learningAnalysis, listProposals } from "@/lib/lab-learning/store";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/learning — what the Lab's execution history shows (KAN-218, D-423): recurring problems ranked by
 * frequency x confidence x impact, each deterministic, transient or inconclusive, with its confidence or "insufficient
 * data"; the recipes seen to be flaky; the proposals; and the switches (suggestions, evidence reuse). Read-only.
 * Admins only.
 */
export const GET = seoRoute("lab-learning", {}, async () => {
  const cfg = learningConfig(await runtimeEnv());
  const { analysis } = await learningAnalysis({ cfg });
  return json({
    switches: { suggestions: cfg.suggestions, reuse: cfg.reuse, reuseMaxAgeHours: cfg.reuseMaxAgeMs / 3600_000, minSample: cfg.minSample, windowDays: cfg.windowDays, minConfidence: cfg.minConfidence },
    analysis,
    proposals: await listProposals(),
  });
});
