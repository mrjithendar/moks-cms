import { z } from "zod";
import { getDb } from "@/db";
import { linkedValidatable, returnLinkedForValidation } from "@/lib/editorial/calendar-topics";
import { decideTopic } from "@/lib/editorial/ranking";
import { deleteTopic, readTopics, shownTitle, type TopicRow } from "@/lib/editorial/topic-lifecycle";
import { AgentError, kickoff, type FlowName } from "@/lib/seo-agent/client";
import { json, parse, SeoApiError, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** A flow takes at most this many topics per run (validate_calendar_topic / schedule_topic: candidate_ids max 20). */
const PER_RUN = 20;

/** Which selected topics each bulk action applies to; the rest are skipped and counted. */
const APPLIES: Record<"validate" | "reject" | "delete" | "schedule", (t: TopicRow) => boolean> = {
  // Not valid yet, or invalid (a rejected invalid topic is restored first, like Edit → Save and validate again), or a
  // calendar topic that was never validated and whose item never started (KAN-115: it goes back to validation first).
  validate: (t) => (t.status === "new" && t.validationStatus !== "valid") || (t.status === "rejected" && t.validationStatus === "invalid") || linkedValidatable(t),
  reject: (t) => t.status === "new",
  delete: (t) => t.stage !== "trashed", // D-220: to the trash, published ones too
  schedule: (t) => t.status === "new" && t.validationStatus === "valid" && !t.calendarId,
};

/**
 * POST /api/admin/editorial/topics/bulk { action, ids } — Topics → bulk actions (D-213, KAN-63) on up to 100 selected
 * topics: `validate` (validate_calendar_topic_flow, 20 per run), `reject`, `delete` (as Topics → Delete: to the
 * trash with its calendar item and article, D-220) and `schedule` (schedule_topic_flow ranks the valid ones and gives them dates, 20 per run). Each
 * topic's own change is audited where it happens; this records the batch.
 */
export const POST = seoRoute("topic-bulk", { mutating: true, rate: { max: 20, windowSeconds: 600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const b = parse(z.object({ action: z.enum(["validate", "reject", "delete", "schedule"]), ids: z.array(z.string().uuid()).min(1).max(100), reason: z.string().trim().max(300).default("") }), ctx.body ?? {});
  const ids = [...new Set(b.ids)];
  const { rows } = await readTopics({ ids });
  let picked = rows.filter(APPLIES[b.action]);
  const skipped = ids.length - picked.length;
  const actor = { id: ctx.actor.id, label: ctx.actor.label };
  const failed: string[] = [];

  if (b.action === "reject" || b.action === "delete") {
    let done = 0;
    for (const t of picked) {
      try {
        if (b.action === "reject") await decideTopic(t.id, "reject", b.reason || "rejected with other selected topics", actor);
        else await deleteTopic(t.id, ctx.actor);
        done++;
      } catch (e) {
        failed.push(`${shownTitle(t)}: ${(e as Error).message}`);
      }
    }
    await ctx.audit(`topic.bulk.${b.action}`, undefined, { ids: picked.map((t) => t.id), done, skipped, failed: failed.length });
    return json({ done, skipped, failed });
  }

  if (!picked.length) throw new SeoApiError(b.action === "schedule" ? "None of the selected topics is valid and off the calendar: only those can be scheduled." : "None of the selected topics can be validated (only topics not valid yet, invalid ones, or calendar topics not validated whose draft has not started).", 409, "nothing_to_do");
  if (b.action === "validate") for (const t of picked.filter((x) => x.status === "rejected")) await decideTopic(t.id, "restore", "", actor);
  if (b.action === "validate" && picked.some((t) => t.status === "scheduled")) {
    // KAN-115: calendar topics go back to Topics first; one that started meanwhile is left and reported.
    const back = await returnLinkedForValidation(picked.filter((t) => t.status === "scheduled").map((t) => t.id), actor, await getDb());
    const left = new Set(back.skipped.map((x) => x.id));
    for (const t of picked.filter((x) => left.has(x.id))) failed.push(`${shownTitle(t)}: ${back.skipped.find((x) => x.id === t.id)!.reason}`);
    picked = picked.filter((t) => !left.has(t.id));
    if (!picked.length) throw new SeoApiError(`None of the selected topics can be validated: ${failed.join("; ")}`, 409, "nothing_to_do");
  }
  const flow: FlowName = b.action === "validate" ? "validate_calendar_topic_flow" : "schedule_topic_flow";
  const runIds: string[] = [];
  for (let i = 0; i < picked.length; i += PER_RUN) {
    const chunk = picked.slice(i, i + PER_RUN).map((t) => t.id);
    try {
      const r = await kickoff(flow, { candidate_ids: chunk, actor: ctx.actor.label }, { actor: ctx.actor.label });
      runIds.push(r.run_id);
    } catch (e) {
      if (!(e instanceof AgentError)) throw e;
      failed.push(`${chunk.length} topic(s): the SEO agent did not start it (${e.message})`);
    }
  }
  await ctx.audit(`topic.bulk.${b.action}`, undefined, { ids: picked.map((t) => t.id), runIds, skipped, failed: failed.length });
  if (!runIds.length) throw new SeoApiError(`The SEO agent did not start it: ${failed.join("; ")}`, 503, "agent");
  return json({ done: picked.length, skipped, failed, runIds, href: runIds.length === 1 ? `/admin/crewai/runs/${runIds[0]}` : "/admin/crewai/runs" });
});
