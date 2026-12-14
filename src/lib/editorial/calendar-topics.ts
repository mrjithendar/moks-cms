import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { CALENDAR_TOPIC_SOURCE, type CalendarOrigin } from "./calendar-leftovers";

/**
 * D-217 (KAN-104): every calendar item has a topic, so Topics lists what the Calendar lists.
 *
 * Topics reads `seo_topic_candidates`; a calendar item reached Topics only when a topic flow scheduled it (D-178). Items
 * written to the calendar directly have no topic: editorial ideas, a person's items (MCP add_calendar_topic, the
 * Calendar form), articles pushed from Git (D-199), Ask the Blog and Promotion ideas, the ML and Analytics ideas. So
 * Topics showed "Scheduled 2" while the Calendar showed three scheduled items, and a Git article was not in Topics.
 *
 * Each such item gets a linked topic: status `scheduled`, `calendar_id` the item, so its stage follows the item
 * (stageOf in topic-lifecycle.ts) exactly like a topic the flows scheduled; deleting or rescheduling it from Topics acts
 * on the item, as for any scheduled topic. Its source is kind "calendar" with the item's source as ref, and
 * `signals.calendar` the item's brief, as D-208 records it. Its validation stays `new`: it reached the calendar another
 * way, and `validation_explanation` says so. That keeps publication's "topic validated" requirement (lifecycle.ts
 * candidate_validation) exactly as it was for an item without a topic: not validated unless a person overrides it;
 * the validation flows only take topics with status `new`, so nothing validates it now. The quality check's
 * "validated topic" (quality/facts.ts loadTopic) skips it (`selected_by` LINKED_BY): the item is judged as one that did
 * not come through topic selection, a warning, as before; seeing `new` there failed the check and blocked every such
 * item (caught by article-quality.test.ts after #405 merged, before it was released).
 *
 * Left alone:
 *   - dropped items (deleted, or returned to Topics by D-208);
 *   - the items D-208 returns to Topics (undated, never started, not a person's or Git's): they become a new topic
 *     there, and a linked topic here would stop that (D-208 skips items a topic points at).
 *
 * The title's fingerprint is the topic's, so discovery merges a later find of the same title into it (discovery.ts);
 * when another topic already has that fingerprint (a dropped topic's, or one not linked), it is `calendar:<item id>`.
 * Runs in the worker's editorial tick before D-208, BATCH items a tick; it writes only topics, never the item, so it
 * runs also while automatic work is paused.
 */

const BATCH = 50;
/** `selected_by` of a linked topic: readers that judge an item by its topic (the quality check) skip it. */
export const LINKED_BY = "calendar";
export const LINKED_EXPLANATION = "Added to the calendar directly, not found by topic discovery: this topic follows its calendar item and was not validated as a topic (D-217).";

/** Items D-208 returns to Topics; kept in step with `eligible` in calendar-leftovers.ts (without the open-draft check, which only delays it). */
const returnedByD208 = sql`(
  c.status in ('suggested', 'approved') and c.target_date is null and c.post_id is null
  and c.pipeline_state in ('calendar_created', 'topic_selected')
  and c.schedule_origin is distinct from 'person'
  and coalesce(c.brief ->> 'source', '') not in ('manual', 'git')
  and c.brief ->> 'writingDeferred' is distinct from 'true')`;

const needsTopic = sql`
  c.status <> 'dropped' and coalesce(c.pipeline_state, '') <> 'cancelled'
  and not exists (select 1 from seo_topic_candidates t where t.calendar_id = c.id)
  and not ${returnedByD208}`;

type Item = { id: string; title: string; category: string | null; kind: string | null; brief: Record<string, unknown> | string | null; created_at: string | null };

const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()) : []);

/** Gives calendar items without a topic a linked one. Returns how many were linked. */
export async function linkCalendarTopics(db: Db, now = new Date()): Promise<number> {
  const items = rowsOf<Item>(await db.execute(sql`select c.id, c.title, c.category, c.kind, c.brief, c.created_at from seo_editorial_calendar c where ${needsTopic} order by c.created_at limit ${BATCH}`));
  if (!items.length) return 0;
  const [{ topicFingerprint }, { isTimeSensitive }] = await Promise.all([import("./x-api"), import("./pipeline")]);
  let linked = 0;
  for (const item of items) {
    try {
      const brief = (typeof item.brief === "string" ? JSON.parse(item.brief) : (item.brief ?? {})) as Record<string, unknown>;
      const source = str(brief.source) ?? null;
      const primaryKeyword = str(brief.primaryKeyword) ?? str(brief.targetKeyword);
      const notes = str(brief.notes);
      const added = item.created_at ? new Date(item.created_at).toISOString() : now.toISOString();
      const origin: CalendarOrigin = {
        itemId: item.id,
        source,
        kind: item.kind,
        addedAt: item.created_at ? added : null,
        returnedAt: now.toISOString(),
        ...(notes ? { notes } : {}),
        ...(primaryKeyword ? { primaryKeyword } : {}),
        ...(str(brief.gap) ? { gap: str(brief.gap) } : {}),
        ...(str(brief.audience) ? { audience: str(brief.audience) } : {}),
        ...(str(brief.intent) ? { intent: str(brief.intent) } : {}),
      };
      const keywords = [...new Set([...(primaryKeyword ? [primaryKeyword] : []), ...strList(brief.supportingQueries)])];
      const fp = topicFingerprint(item.title);
      const [taken] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_topic_candidates where fingerprint = ${fp} limit 1`));
      const rows = rowsOf<{ id: string }>(
        await db.execute(sql`
          insert into seo_topic_candidates (fingerprint, title, summary, keywords, category, time_sensitive, sources, signals, first_run_id, last_run_id,
            status, validation_status, validation_explanation, calendar_id, selected_by, planned_at, decided_at, first_seen_at, last_seen_at, updated_at)
          select ${taken ? `calendar:${item.id}` : fp}, ${item.title}, ${notes ?? str(brief.gap) ?? ""}, ${textArray(keywords)}::text[], ${item.category}, ${isTimeSensitive(brief)},
            ${JSON.stringify([{ kind: CALENDAR_TOPIC_SOURCE, ref: source ?? "editorial" }])}::jsonb, ${JSON.stringify({ calendar: origin })}::jsonb,
            ${CALENDAR_TOPIC_SOURCE}, ${CALENDAR_TOPIC_SOURCE}, 'scheduled', 'new', ${LINKED_EXPLANATION}, ${item.id}, ${LINKED_BY},
            ${added}::timestamptz, ${now.toISOString()}::timestamptz, ${added}::timestamptz, ${added}::timestamptz, now()
          from seo_editorial_calendar c where c.id = ${item.id} and ${needsTopic}
          on conflict (fingerprint) do nothing returning id`),
      );
      if (rows.length) linked++;
    } catch (err) {
      log.warn("calendar item not linked to a topic", { operation: "editorial_link_topics", err });
    }
  }
  if (linked) log.info("calendar items linked to topics", { operation: "editorial_link_topics", outcome: String(linked) });
  return linked;
}

// --- KAN-115: Validate on a linked topic -------------------------------------------------------------------------------

/**
 * KAN-115 (D-278): a person asks to validate a linked topic (above), e.g. a topic added with MCP add_calendar_topic
 * before that tool validated (or a Calendar-form item from before D-196). The validation flows take only topics with
 * status `new`, so Topics → Validate refused it ("None of the selected topics can be validated") and the single
 * Validate started a run with nothing to claim.
 *
 * A linked topic whose calendar item never started (suggested/approved, no post, pipeline calendar_created or
 * topic_selected, no open draft) and that is not a Git article (D-223: Git articles are never re-planned by the crew)
 * goes back to the topic flow the way a topic added on the Calendar page starts (D-196): in one transaction its item is
 * dropped (as Delete does) and the topic becomes `new` / validation `new`, no calendar item, with `signals.manual`
 * holding what the item had: category, notes, primary keyword, and its date and time when they are today or later.
 * Validated valid, D-196 schedules it at once on that date (or the next free slot) and drafts it; invalid, it is under
 * Topics → Invalid with the reason. Dropping the item first keeps the validator's duplicate check from seeing it.
 */
export const RETURNED_TO_VALIDATE_NOTE = "Returned to Topics to be validated, at a person's request (KAN-115). Valid, it comes back on the calendar and is drafted.";
const OPEN_DRAFTS = ["generating", "ready_for_review", "generation_failed", "scheduled", "publishing"];

/** The item conditions, checked again in the update so a race (a date that started a draft meanwhile) leaves it. */
const notStarted = sql`
  c.status in ('suggested', 'approved') and c.post_id is null
  and c.pipeline_state in ('calendar_created', 'topic_selected')
  and coalesce(c.brief ->> 'source', '') <> 'git'
  and not exists (select 1 from seo_drafts d where d.calendar_id = c.id and d.status in (${sql.join(OPEN_DRAFTS.map((s) => sql`${s}`), sql`, `)}))`;

/** Topics' view of the same rule (pure): a linked topic, not validated as valid, whose item never started. */
export function linkedValidatable(t: {
  status: string;
  validationStatus: string;
  calendarId: string | null;
  calendar?: { status: string; pipelineState: string | null; postId: string | null } | null;
  signals: Record<string, unknown> | null;
  sources: { kind: string; ref?: string | null }[];
}): boolean {
  const origin = t.signals?.calendar as { itemId?: string } | undefined;
  return (
    t.status === "scheduled" &&
    (t.calendar?.status === "suggested" || t.calendar?.status === "approved") &&
    !t.calendar.postId &&
    (t.calendar.pipelineState === "calendar_created" || t.calendar.pipelineState === "topic_selected") &&
    t.validationStatus !== "valid" &&
    Boolean(t.calendarId) &&
    origin?.itemId === t.calendarId &&
    !t.sources.some((s) => s.kind === "git" || (s.kind === CALENDAR_TOPIC_SOURCE && s.ref === "git"))
  );
}

/**
 * Returns the given linked topics to validation (see above). Returns the ids that went back; the others are left as
 * they are with the reason. Never starts the flow itself: the caller starts validate_calendar_topic_flow for `returned`.
 */
export async function returnLinkedForValidation(ids: string[], actor: { id: string | null; label: string }, db: Db, now = new Date()): Promise<{ returned: string[]; skipped: { id: string; reason: string }[] }> {
  const [{ istToday }, { moveTo }, { auditSafe }] = await Promise.all([import("../seo-intel/calendar"), import("./pipeline"), import("../audit")]);
  const today = istToday(now);
  const returned: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const id of ids) {
    const [row] = rowsOf<{ item_id: string; title: string; category: string | null; brief: Record<string, unknown> | string | null; target_date: string | Date | null; target_time: string | null }>(
      await db.execute(sql`
        select c.id as item_id, c.title, c.category, c.brief, c.target_date, c.target_time
        from seo_topic_candidates t join seo_editorial_calendar c on c.id = t.calendar_id
        where t.id = ${id} and t.status = 'scheduled' and t.selected_by = ${LINKED_BY} and t.validation_status <> 'valid' and ${notStarted}`),
    );
    if (!row) {
      skipped.push({ id, reason: "Not a calendar topic that can go back to validation: its item has started, has a draft or post, or comes from Git." });
      continue;
    }
    const brief = (typeof row.brief === "string" ? JSON.parse(row.brief) : (row.brief ?? {})) as Record<string, unknown>;
    const day = row.target_date ? (row.target_date instanceof Date ? row.target_date.toISOString() : String(row.target_date)).slice(0, 10) : null;
    const keepDate = day && day >= today ? day : null;
    const manual = {
      by: actor.label,
      at: now.toISOString(),
      ...(keepDate ? { targetDate: keepDate, ...(row.target_time ? { targetTime: String(row.target_time).slice(0, 5) } : {}) } : {}),
      ...(row.category ? { category: row.category } : {}),
      ...(str(brief.notes) ? { notes: str(brief.notes) } : {}),
      ...(str(brief.primaryKeyword) ?? str(brief.targetKeyword) ? { primaryKeyword: str(brief.primaryKeyword) ?? str(brief.targetKeyword) } : {}),
    };
    const done = await db.transaction(async (tx) => {
      const dropped = rowsOf<{ id: string }>(
        await tx.execute(sql`
          update seo_editorial_calendar c set status = 'dropped', target_date = null, target_time = null, scheduled_by = null, schedule_note = null, schedule_origin = null, updated_at = now()
          where c.id = ${row.item_id} and ${notStarted} returning c.id`),
      );
      if (!dropped.length) return false;
      const back = rowsOf<{ id: string }>(
        await tx.execute(sql`
          update seo_topic_candidates set status = 'new', validation_status = 'new', validation_attempts = 0, validation_error = null, validation_explanation = null,
            calendar_id = null, selected_by = null, planned_at = null, decided_at = null, scheduled_for = null, validation_claimed_by = null, validation_claimed_at = null,
            signals = jsonb_set(coalesce(signals, '{}'::jsonb), '{manual}', ${JSON.stringify(manual)}::jsonb), updated_at = now()
          where id = ${id} and status = 'scheduled' and selected_by = ${LINKED_BY} and calendar_id = ${row.item_id} returning id`),
      );
      if (!back.length) throw new TopicChanged();
      return true;
    }).catch((err) => {
      if (err instanceof TopicChanged) return false;
      throw err;
    });
    if (!done) {
      skipped.push({ id, reason: "It changed meanwhile: reload and try again." });
      continue;
    }
    await moveTo(row.item_id, "cancelled", { actor: actor.label, db, note: RETURNED_TO_VALIDATE_NOTE, detail: { topicId: id, rule: "KAN-115" } });
    await auditSafe(actor, "editorial.topic.to_validation", id, { calendarId: row.item_id, title: row.title, targetDate: keepDate });
    returned.push(id);
  }
  return { returned, skipped };
}

class TopicChanged extends Error {}
