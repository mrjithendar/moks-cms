import { addManualTopic } from "@/lib/editorial/topic-flows";
import { AgentError, kickoff } from "@/lib/seo-agent/client";
import { createSchema, istToday, listCalendar } from "@/lib/seo-intel/calendar";
import { json, parse, SeoApiError, seoRoute } from "@/lib/seo-intel/http";
import { isDay } from "@/lib/seo-intel/sqlutil";

export const dynamic = "force-dynamic";

/** GET /api/admin/seo/calendar?from&to&status — scheduled items in the range plus unscheduled ones. */
export const GET = seoRoute("calendar", {}, async (_req, ctx) => {
  const from = ctx.query.get("from");
  const to = ctx.query.get("to");
  return json(await listCalendar({ from: isDay(from) ? from : undefined, to: isDay(to) ? to : undefined, status: ctx.query.get("status") ?? undefined }));
});

/**
 * POST /api/admin/seo/calendar — add a topic by hand { title, category?, targetDate?, targetTime?, notes?, primaryKeyword? }
 * (primaryKeyword: the search query it should rank for, D-164). D-196: the topic is validated first, like a discovered
 * one (validate_calendar_topic_flow, started now): valid → its calendar entry on the chosen date (or the next free
 * slot) and its draft; invalid → Editorial → Calendar, Closed, validation Invalid, with the reason, where it can be edited and
 * validated again or marked valid. A title that repeats the calendar or a recent article is invalid at once. When the
 * agent cannot start validation now, the next hourly validation run takes the topic.
 */
export const POST = seoRoute("calendar-create", { mutating: true }, async (_req, ctx) => {
  const input = parse(createSchema, ctx.body);
  if (input.targetDate && input.targetDate < istToday()) {
    throw new SeoApiError("Pick today or a future date (IST).", 400, "invalid");
  }
  const added = await addManualTopic(input, { id: ctx.actor.id, label: ctx.actor.label });
  const topicsHref = `/admin/calendar?status=${added.validationStatus === "invalid" ? "closed&validation=invalid" : "new&validation=new"}`;
  if (added.validationStatus === "invalid") return json({ ...added, href: topicsHref, message: `Not valid: ${added.reason} It is in Calendar under Closed, validation Invalid, where you can edit it.` }, 201);
  try {
    const r = await kickoff("validate_calendar_topic_flow", { candidate_ids: [added.candidateId], actor: ctx.actor.label }, { actor: ctx.actor.label });
    await ctx.audit("topic.validate", added.candidateId, { runId: r.run_id, manual: true });
    return json({ ...added, runId: r.run_id, href: topicsHref, message: "Added. It is being validated: when valid it goes on the calendar and its draft starts; when not, it is under Topics → Invalid with the reason." }, 201);
  } catch (e) {
    if (!(e instanceof AgentError)) throw e;
    return json({ ...added, runId: null, href: topicsHref, message: `Added. Validation did not start now (${e.message}); the next validation run takes it.` }, 201);
  }
});
