import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { auditSafe } from "../audit";
import { log } from "../log";
import type { EditorialSettings } from "./settings";

/**
 * D-208 (KAN-25): undated calendar items that were never started go back to Topics, so validation and ranking plan them
 * like any topic. Since D-196 everything new reaches the calendar through the topic flows (validated, then given a
 * slot); calendar items without a date are left over from before that, or come from producers that still write the
 * calendar directly (the weekly automatic ideas, Ask the Blog gaps, Promotion ideas). Nothing gave them a date: the
 * preparation-time drafts need one, the publishing policy acts only on validated drafts, and schedule_topic_flow
 * schedules topics, not calendar items.
 *
 * An item is returned when all of these hold:
 *   - status suggested or approved, no target date, no post, pipeline state calendar_created or topic_selected (never
 *     started), no open draft run;
 *   - nobody chose it: its schedule is not a person's (schedule_origin 'person'), and it was not added by a person
 *     (brief source manual, e.g. MCP add_calendar_topic) or pushed from Git;
 *   - it is not a topic's own entry (a topic whose calendar_id is the item), and not already found to repeat a topic.
 *   - its writing was not held back by the pause (brief.writingDeferred, D-184): the editorial tick writes it after
 *     Resume, dated or not (D-281).
 *
 * For each: in one transaction the item is dropped (as Delete does: hidden, fingerprint kept, so the automatic ideas do
 * not add it again) and a topic is inserted (status new, validation new) with its title, notes, keywords, category and
 * source (kind "calendar", ref the item's source; signals.calendar keeps the rest of the brief). Dropping first means
 * the validator's duplicate check (takenTitles) no longer sees the item, so the topic is not invalid against itself. A
 * topic with the same fingerprint already exists: the item stays and is noted, and is not looked at again.
 * Afterwards the item's history gets a "cancelled" step with the topic, and the audit log an entry.
 *
 * Runs in the worker's editorial tick (every minute), so the leftovers go on the first tick after release and future
 * ones within a minute. Not while automatic work is paused (D-184): returned topics would be scheduled by
 * schedule_topic_flow, which the pause is meant to stop; they go after Resume. Not without the SEO agent: nothing would
 * validate them.
 */

export const CALENDAR_TOPIC_SOURCE = "calendar";
export const RETURNED_NOTE = "Had no date and was never started: returned to Topics to be validated and scheduled (D-208).";
export const TOPIC_EXISTS_NOTE = "Has no date, and a topic with the same title is already under Topics: it is planned there. Delete this item, or give it a date.";
const OPEN_DRAFTS = ["generating", "ready_for_review", "generation_failed", "scheduled", "publishing"];
const BATCH = 20;
const AUTOMATION = "editorial-automation";

/** What a topic returned from the calendar keeps of its item (signals.calendar). */
export type CalendarOrigin = {
  itemId: string;
  source: string | null;
  kind: string | null;
  addedAt: string | null;
  returnedAt: string;
  notes?: string;
  primaryKeyword?: string;
  gap?: string;
  audience?: string;
  intent?: string;
  outline?: string[];
};

export function calendarOriginOf(t: { signals: Record<string, unknown> | null }): CalendarOrigin | null {
  const c = t.signals?.calendar;
  return c && typeof c === "object" && !Array.isArray(c) ? (c as CalendarOrigin) : null;
}

const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim()) : []);

/** The conditions an item must still meet when it is dropped (checked again in the update, so a race leaves it). */
const eligible = sql`
  c.status in ('suggested', 'approved') and c.target_date is null and c.post_id is null
  and c.pipeline_state in ('calendar_created', 'topic_selected')
  and c.schedule_origin is distinct from 'person'
  and coalesce(c.brief ->> 'source', '') not in ('manual', 'git')
  and c.brief ->> 'writingDeferred' is distinct from 'true'
  and not exists (select 1 from seo_drafts d where d.calendar_id = c.id and d.status in (${sql.join(OPEN_DRAFTS.map((s) => sql`${s}`), sql`, `)}))
  and not exists (select 1 from seo_topic_candidates t where t.calendar_id = c.id)`;

type Item = { id: string; title: string; category: string | null; kind: string | null; brief: Record<string, unknown> | null; created_at: string | null };

/** Returns the undated, never-started items to Topics. Returns how many went. */
export async function returnUndatedItems(db: Db, settings: Pick<EditorialSettings, "paused">, now = new Date()): Promise<number> {
  if (settings.paused) return 0;
  const { orchestrator } = await import("../seo-agent/endpoint");
  if ((await orchestrator()) === "legacy") return 0;
  const items = rowsOf<Item>(
    await db.execute(sql`
      select c.id, c.title, c.category, c.kind, c.brief, c.created_at from seo_editorial_calendar c
      where ${eligible} and c.pipeline_note is distinct from ${TOPIC_EXISTS_NOTE}
      order by c.created_at limit ${BATCH}`),
  );
  if (!items.length) return 0;
  const [{ topicFingerprint }, { isTimeSensitive, moveTo }] = await Promise.all([import("./x-api"), import("./pipeline")]);
  let returned = 0;
  for (const item of items) {
    try {
      const brief = (typeof item.brief === "string" ? JSON.parse(item.brief) : (item.brief ?? {})) as Record<string, unknown>;
      const fp = topicFingerprint(item.title);
      const source = str(brief.source) ?? null;
      const primaryKeyword = str(brief.primaryKeyword) ?? str(brief.targetKeyword);
      const notes = str(brief.notes);
      const origin: CalendarOrigin = {
        itemId: item.id,
        source,
        kind: item.kind,
        addedAt: item.created_at ? new Date(item.created_at).toISOString() : null,
        returnedAt: now.toISOString(),
        ...(notes ? { notes } : {}),
        ...(primaryKeyword ? { primaryKeyword } : {}),
        ...(str(brief.gap) ? { gap: str(brief.gap) } : {}),
        ...(str(brief.audience) ? { audience: str(brief.audience) } : {}),
        ...(str(brief.intent) ? { intent: str(brief.intent) } : {}),
        ...(strList(brief.outline).length ? { outline: strList(brief.outline) } : {}),
      };
      const keywords = [...new Set([...(primaryKeyword ? [primaryKeyword] : []), ...strList(brief.supportingQueries)])];
      const summary = notes ?? str(brief.gap) ?? "";
      const topicId = await db.transaction(async (tx) => {
        const [exists] = rowsOf<{ id: string }>(await tx.execute(sql`select id from seo_topic_candidates where fingerprint = ${fp} limit 1`));
        if (exists) return null;
        const dropped = rowsOf<{ id: string }>(
          await tx.execute(sql`
            update seo_editorial_calendar c set status = 'dropped', target_date = null, target_time = null, scheduled_by = null, schedule_note = null, schedule_origin = null, updated_at = now()
            where c.id = ${item.id} and ${eligible} returning c.id`),
        );
        if (!dropped.length) return undefined; // started, dated or deleted meanwhile
        const [row] = rowsOf<{ id: string }>(
          await tx.execute(sql`
            insert into seo_topic_candidates (fingerprint, title, summary, keywords, category, time_sensitive, sources, signals, first_run_id, last_run_id, status, validation_status)
            values (${fp}, ${item.title}, ${summary}, ${textArray(keywords)}::text[], ${item.category}, ${isTimeSensitive(brief)},
              ${JSON.stringify([{ kind: CALENDAR_TOPIC_SOURCE, ref: source ?? "calendar" }])}::jsonb, ${JSON.stringify({ calendar: origin })}::jsonb,
              ${CALENDAR_TOPIC_SOURCE}, ${CALENDAR_TOPIC_SOURCE}, 'new', 'new')
            on conflict (fingerprint) do nothing returning id`),
        );
        if (!row) throw new TopicTaken();
        return row.id;
      }).catch((err) => {
        if (err instanceof TopicTaken) return null;
        throw err;
      });
      if (topicId === undefined) continue;
      if (topicId === null) {
        await db.execute(sql`update seo_editorial_calendar set pipeline_note = ${TOPIC_EXISTS_NOTE} where id = ${item.id} and pipeline_note is distinct from ${TOPIC_EXISTS_NOTE}`);
        continue;
      }
      await moveTo(item.id, "cancelled", { actor: AUTOMATION, db, note: RETURNED_NOTE, detail: { topicId, rule: "D-208" } });
      await auditSafe({ id: null, label: AUTOMATION }, "editorial.calendar.to_topic", item.id, { topicId, title: item.title, source });
      returned++;
    } catch (err) {
      log.warn("undated calendar item not returned to Topics", { operation: "editorial_return_undated", err });
    }
  }
  if (returned) log.info("undated calendar items returned to Topics", { operation: "editorial_return_undated", outcome: String(returned) });
  return returned;
}

class TopicTaken extends Error {}
