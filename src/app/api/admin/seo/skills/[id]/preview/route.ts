import { agentApiError } from "@/lib/crewai/agent-http";
import { previewAdminSkill } from "@/lib/seo-agent/client";
import { skillPreviewInput } from "@/lib/seo-agent/skills";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST {agent, version?} — what one agent receives of this skill (the current text, or a stored version before
 * rolling back to it), from the SEO agent's skill registry preview (KAN-183, D-393). No model call, nothing saved.
 */
export const POST = seoRoute<{ id: string }>("skill-preview", { mutating: true, rate: { max: 60, windowSeconds: 600 } }, async (_req, ctx, p) => {
  const { agent, skill } = await skillPreviewInput(p.id, ctx.body ?? {});
  try {
    return json({ preview: await previewAdminSkill(agent, skill) });
  } catch (e) {
    agentApiError(e);
  }
});
