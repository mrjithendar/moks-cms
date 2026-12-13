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
  and coalesce(c.brief ->> 'source', '') not in ('manual', 'git'))`;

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
