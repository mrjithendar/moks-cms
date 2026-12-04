import { z } from "zod";
import { decideTopic } from "@/lib/editorial/ranking";
import { overrideTopic } from "@/lib/editorial/validation";
import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/editorial/topics/{id} — a person's decision on a discovered topic (D-151):
 * - `select`: the Editorial planning crew plans it and it becomes a calendar entry (editorial_selection_flow);
 * - `reject` (with an optional reason) / `restore` (back to discovered);
 * - `override` (Add anyway, D-161; with an optional reason): skips topic validation for it, then as `select`;
 * - `check` (D-162): the Topic validation crew researches it and stores the verdict; nothing is planned.
 */
export const POST = seoRoute<{ id: string }>("topic-decide", { mutating: true, rate: { max: 60, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Topic not found.", 404, "not_found");
  const b = parse(z.object({ action: z.enum(["select", "reject", "restore", "override", "check"]), reason: z.string().trim().max(300).default("") }), ctx.body ?? {});
  if (b.action === "check") {
    try {
      const r = await kickoff("topic_validation_flow", { candidate_ids: [id], plan: false, actor: ctx.actor.label }, { actor: ctx.actor.label });
      await ctx.audit("topic.check", id, { runId: r.run_id });
      return json({ runId: r.run_id, href: `/admin/crewai/runs/${r.run_id}` });
    } catch (e) {
      if (e instanceof AgentError) throw new SeoApiError(`The SEO agent did not start the check: ${e.message}`, e.status >= 500 ? 503 : e.status, "agent");
      throw e;
    }
  }
  if (b.action === "override") await overrideTopic(id, b.reason, { id: ctx.actor.id, label: ctx.actor.label });
  if (b.action === "select" || b.action === "override") {
    try {
      const r = await kickoff("editorial_selection_flow", { candidate_ids: [id], actor: ctx.actor.label }, { actor: ctx.actor.label });
      await ctx.audit(b.action === "override" ? "topic.override.select" : "topic.select", id, { runId: r.run_id });
      return json({ runId: r.run_id, href: `/admin/crewai/runs/${r.run_id}` });
    } catch (e) {
      if (e instanceof AgentError) throw new SeoApiError(`The SEO agent did not start planning: ${e.message}`, e.status >= 500 ? 503 : e.status, "agent");
      throw e;
    }
  }
  await decideTopic(id, b.action, b.reason, { id: ctx.actor.id, label: ctx.actor.label });
  return json({ ok: true });
});
