import { z } from "zod";
import { agentApiError } from "@/lib/crewai/agent-http";
import { AGENT_REF, SKILL_NAME } from "@/lib/editorial/agents";
import { kickoff, previewSkill, resetSkillAssignment, setSkillActive, setSkillAssignment, skillAudit, skillExecutions, skillVersions } from "@/lib/seo-agent/client";
import { json, parse, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

const agent = z.string().regex(AGENT_REF, "an agent as <crew>.<agent>");
const reason = z.string().trim().max(500).optional();
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("activate"), reason }),
  z.object({ action: z.literal("deactivate"), reason: z.string().trim().min(3, "say why it is switched off").max(500) }),
  z.object({ action: z.literal("assign"), agent, reason }),
  z.object({ action: z.literal("unassign"), agent, reason }),
  z.object({ action: z.literal("reset"), agent, reason }),
  z.object({ action: z.literal("preview"), agent }),
  // A test run: the agent's input as JSON (checked by the agent against that agent's input model). The whole request is
  // at most 200 kB (seoRoute); the input at most 150,000 characters, so the refusal says which part is too long.
  z.object({
    action: z.literal("test"),
    agent,
    input: z.record(z.string(), z.unknown()).refine((v) => JSON.stringify(v).length <= 150_000, "at most 150,000 characters of JSON"),
    note: z.string().trim().max(500).optional(),
  }),
]);

/** GET /api/admin/crewai/skills/{name} — a registry skill's versions, audit trail and latest executions. */
export const GET = seoRoute<{ name: string }>("crewai-skill", {}, async (_req, _ctx, p) => {
  if (!SKILL_NAME.test(p.name) || p.name.length > 64) throw new SeoApiError("Unknown skill.", 404, "not_found");
  try {
    const [versions, audit, executions] = await Promise.all([skillVersions({ skill: p.name }), skillAudit({ skill: p.name, limit: 100 }), skillExecutions({ skill: p.name, limit: 100 })]);
    return json({ versions: versions.items, audit: audit.items, executions: executions.items });
  } catch (e) {
    agentApiError(e);
  }
});

/**
 * POST /api/admin/crewai/skills/{name} — one registry skill (D-177, D-183). Its text is never changed here: a skill is
 * package files in the SEO agent's image, changed only by a reviewed pull request.
 * - {action: "activate" | "deactivate", reason}: for every agent (deactivating needs a reason).
 * - {action: "assign" | "unassign", agent, reason?}: for one agent, over skill_assignments.yaml (the database wins).
 * - {action: "reset", agent, reason?}: drop that change; the YAML decides again.
 * - {action: "preview", agent}: whether the agent gets the skill now and why, and its exact text. No model call.
 * - {action: "test", agent, input, note?}: skill_test_flow runs the agent once with the skill for that run only. It saves
 *   nothing; the run opens in the console.
 * Changes are audit-logged here and in the agent's own skill audit trail (crew_skill_audit).
 */
export const POST = seoRoute<{ name: string }>("crewai-skill-action", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, p) => {
  if (!SKILL_NAME.test(p.name) || p.name.length > 64) throw new SeoApiError("Unknown skill.", 404, "not_found");
  const b = parse(action, ctx.body ?? {});
  const actor = ctx.actor.label;
  try {
    switch (b.action) {
      case "activate":
      case "deactivate": {
        const st = await setSkillActive(p.name, b.action === "activate", actor, b.reason ?? null);
        await ctx.audit(`crewai.skill.${b.action}`, p.name, { reason: b.reason ?? null });
        return json({ state: st });
      }
      case "assign":
      case "unassign": {
        const view = await setSkillAssignment(p.name, b.agent, b.action === "assign", actor, b.reason ?? null);
        await ctx.audit(`crewai.skill.${b.action}`, p.name, { agent: b.agent, reason: b.reason ?? null });
        return json({ agent: view });
      }
      case "reset": {
        const view = await resetSkillAssignment(p.name, b.agent, actor, b.reason ?? null);
        await ctx.audit("crewai.skill.reset", p.name, { agent: b.agent, reason: b.reason ?? null });
        return json({ agent: view });
      }
      case "preview":
        return json({ preview: await previewSkill(p.name, b.agent) });
      case "test": {
        const r = await kickoff("skill_test_flow", { skill: p.name, agent: b.agent, input: b.input, ...(b.note ? { note: b.note } : {}) }, { triggeredBy: "manual", actor });
        await ctx.audit("crewai.skill.test", p.name, { agent: b.agent, runId: r.run_id, existing: r.existing, inputKeys: Object.keys(b.input) });
        return json({ runId: r.run_id, status: r.status, existing: r.existing }, r.existing ? 200 : 202);
      }
    }
  } catch (e) {
    agentApiError(e);
  }
});
