import { sql } from "drizzle-orm";
import { z } from "zod";
import { titleField } from "@/lib/editorial/titles";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { LINKED_BY, returnLinkedForValidation } from "@/lib/editorial/calendar-topics";
import { decideTopic } from "@/lib/editorial/ranking";
import { archiveTopic, deleteTopic } from "@/lib/editorial/topic-lifecycle";
import { editTopic, vouchForTopic } from "@/lib/editorial/topic-flows";
import { deleteTopicForever, restoreTopic } from "@/lib/editorial/trash";
import { AgentError, kickoff, type FlowName } from "@/lib/seo-agent/client";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** D-343: the shortest reason a person can give for overriding a validation decision. */
const MIN_DECISION_REASON = 5;

/**
 * POST /api/admin/editorial/topics/{id} — a person's decision on a topic (D-178):
 * - `validate`: validate_calendar_topic_flow validates it now (whatever its verdict so far); nothing is scheduled;
 * - `schedule`: schedule_topic_flow ranks it and gives it a calendar date (a valid topic only);
 * - `override` (Add anyway) with a reason: it counts as valid, then as `schedule`;
 * - `reject` with a reason / `restore` (back to new, validated again; a reason is optional);
 *   D-343: overriding validation either way needs the reason (MIN_DECISION_REASON characters); it is kept on the topic
 *   (validation.editorDecision, with what validation had decided) and in the audit log;
 * - `edit` (D-196, Topics → Edit: `title`, `description`, `then`): a person rewrites a topic not on the calendar, then
 *   `validate` (back to new and validated now; valid → scheduled and drafted at once), `valid` (Mark valid: as
 *   `override`, so it is scheduled and drafted now) or `save` (only the words).
 * `check` and `select` are the old names of `validate` and `schedule`.
 * D-213 (KAN-63, Topics lists every topic): `edit` also takes `keyword` (the target keyword), `category` and `angle`;
 * `delete` (D-220, KAN-106) moves the topic to the trash with its calendar item and its article, draft or published;
 * `untrash` brings all three back and `delete_forever` deletes all three for good (lib/editorial/trash.ts);
 * `archive` / `unarchive` put a published topic away from the lists or back. Date changes and
 * regenerating a draft go through the calendar item's own routes (/api/admin/seo/calendar/{calendarId}/…).
 */
export const POST = seoRoute<{ id: string }>("topic-decide", { mutating: true, rate: { max: 60, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx, { id }) => {
  if (!UUID.test(id)) throw new SeoApiError("Topic not found.", 404, "not_found");
  const b = parse(
    z.object({
      action: z.enum(["validate", "schedule", "reject", "restore", "override", "check", "select", "edit", "delete", "untrash", "delete_forever", "archive", "unarchive"]),
      reason: z.string().trim().max(300).default(""),
      title: titleField().optional(),
      description: z.string().trim().max(2000).default(""),
      then: z.enum(["validate", "valid", "save"]).default("validate"),
      keyword: z.string().trim().max(120).optional(),
      category: z.union([z.string().trim().max(60), z.null()]).optional(),
      angle: z.string().trim().max(300).optional(),
    }),
    ctx.body ?? {},
  );
  if (b.action === "delete") {
    const r = await deleteTopic(id, ctx.actor);
    await ctx.audit("topic.delete", id, r);
    return json(r);
  }
  if (b.action === "untrash") {
    await restoreTopic(id, ctx.actor);
    await ctx.audit("topic.untrash", id, {});
    return json({ ok: true });
  }
  if (b.action === "delete_forever") {
    await deleteTopicForever(id, ctx.actor);
    await ctx.audit("topic.delete_forever", id, {});
    return json({ ok: true });
  }
  if (b.action === "archive" || b.action === "unarchive") {
    await archiveTopic(id, b.action === "archive", ctx.actor);
    await ctx.audit(`topic.${b.action}`, id, {});
    return json({ ok: true });
  }
  if (b.action === "edit") {
    if (!b.title) throw new SeoApiError("A title of at least 5 characters is needed.", 400, "invalid");
    await editTopic(id, { title: b.title, description: b.description, keyword: b.keyword, category: b.category, angle: b.angle }, { id: ctx.actor.id, label: ctx.actor.label }, { revalidate: b.then === "validate" });
    if (b.then === "save") return json({ ok: true });
  }
  const action = b.action === "edit" ? (b.then === "valid" ? "override" : "validate") : b.action === "check" ? "validate" : b.action === "select" ? "schedule" : b.action;
  const start = async (flow: FlowName, inputs: Record<string, unknown>, what: string) => {
    try {
      const r = await kickoff(flow, inputs, { actor: ctx.actor.label });
      await ctx.audit(what, id, { runId: r.run_id });
      return json({ runId: r.run_id, href: `/admin/crewai/runs/${r.run_id}` });
    } catch (e) {
      if (e instanceof AgentError) throw new SeoApiError(`The SEO agent did not start it: ${e.message}`, e.status >= 500 ? 503 : e.status, "agent");
      throw e;
    }
  };
  if (action === "validate") {
    // KAN-115: a calendar topic never validated (e.g. added over MCP before it validated) goes back to Topics first;
    // without this the flow found nothing it could claim.
    const db = await getDb();
    const [t] = rowsOf<{ status: string; selected_by: string | null }>(await db.execute(sql`select status, selected_by from seo_topic_candidates where id = ${id}`));
    if (!t) throw new SeoApiError("Topic not found.", 404, "not_found");
    if (t.status === "scheduled" && t.selected_by === LINKED_BY) {
      const back = await returnLinkedForValidation([id], { id: ctx.actor.id, label: ctx.actor.label }, db);
      if (!back.returned.length) throw new SeoApiError(back.skipped[0]?.reason ?? "This topic cannot be validated now.", 409, "conflict");
    }
  }
  if ((b.action === "override" || b.action === "reject") && b.reason.length < MIN_DECISION_REASON)
    throw new SeoApiError(`Say why (at least ${MIN_DECISION_REASON} characters): the reason is kept on the topic and in the audit log.`, 400, "reason_required");
  if (action === "validate") return start("validate_calendar_topic_flow", { candidate_ids: [id], actor: ctx.actor.label }, "topic.validate");
  if (action === "override") await vouchForTopic(id, b.reason || (b.action === "edit" ? "edited and marked valid" : ""), { id: ctx.actor.id, label: ctx.actor.label });
  if (action === "schedule" || action === "override") {
    const [t] = rowsOf<{ status: string; validation_status: string }>(await (await getDb()).execute(sql`select status, validation_status from seo_topic_candidates where id = ${id}`));
    if (!t) throw new SeoApiError("Topic not found.", 404, "not_found");
    if (t.status !== "new" || t.validation_status !== "valid") throw new SeoApiError(`Only a valid topic that is not scheduled can be scheduled (this one is ${t.status}, ${t.validation_status}). Validate it, or Add anyway.`, 409, "not_valid");
    return start("schedule_topic_flow", { candidate_ids: [id], actor: ctx.actor.label }, action === "override" ? "topic.override.schedule" : "topic.schedule");
  }
  await decideTopic(id, action, b.reason, { id: ctx.actor.id, label: ctx.actor.label });
  return json({ ok: true });
});
