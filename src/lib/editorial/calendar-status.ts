import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { CalStatus } from "../seo-intel/calendar";
import type { PipelineState } from "./pipeline";

/**
 * The calendar row's stored `status` (suggested, approved, drafting, in_review, published, dropped) follows its
 * `pipeline_state` (D-188). This table is the one place that says which statuses a pipeline state rules out and what
 * the status becomes then; moveTo() and reconcileCalendar() apply it, and migration 0085 applied the same table once to
 * the rows written before it (tests/editorial-status-sync.test.ts keeps the two equal).
 *
 * Only contradictions are corrected: a state not listed here (topic_selected, calendar_created, published, cancelled)
 * leaves the status as it is, "published" and "dropped" are never changed (the post and deleteItem own those), and
 * "drafting" / "in_review" are only set on an item that has a post (reconcileCalendar sends a post-less one back to
 * "approved").
 */
type Rule = { to: CalStatus; contradicts: readonly CalStatus[] };

const WRITTEN: Rule = { to: "in_review", contradicts: ["suggested", "approved", "drafting"] };
const WRITING_STOPPED: Rule = { to: "approved", contradicts: ["drafting"] };

export const STATUS_RULES: Readonly<Partial<Record<PipelineState, Rule>>> = {
  // The agent researches and writes it.
  article_research: { to: "drafting", contradicts: ["suggested", "approved", "in_review"] },
  // Writing stopped: nothing is being drafted any more. A written draft that an Improve run failed on stays in review.
  research_failed: WRITING_STOPPED,
  generation_failed: WRITING_STOPPED,
  // The draft is written: images, checks, a person's review, the schedule.
  article_drafted: WRITTEN,
  images_generated: WRITTEN,
  image_generation_failed: WRITTEN,
  ready_for_review: WRITTEN,
  content_validated: WRITTEN,
  scheduled: WRITTEN,
  publish_failed: WRITTEN,
  // The draft failed its checks: it is back with whoever corrects it, not waiting for review.
  validation_failed: { to: "drafting", contradicts: ["suggested", "approved", "in_review"] },
};

const NEEDS_POST: ReadonlySet<CalStatus> = new Set(["drafting", "in_review"]);

/** The status an item should have instead of `status`, or null when the two agree (pure; the SQL below does the same). */
export function correctedStatus(pipelineState: string, status: string, hasPost: boolean): CalStatus | null {
  const rule = STATUS_RULES[pipelineState as PipelineState];
  if (!rule || !rule.contradicts.includes(status as CalStatus)) return null;
  if (NEEDS_POST.has(rule.to) && !hasPost) return null;
  return rule.to;
}

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const entries = Object.entries(STATUS_RULES) as [PipelineState, Rule][];

/** The WHERE condition of a contradicting row of seo_editorial_calendar (alias c), from STATUS_RULES. */
const contradiction = sql.raw(
  `(${entries
    .map(([state, r]) => `(c.pipeline_state = ${lit(state)} and c.status in (${r.contradicts.map(lit).join(", ")})${NEEDS_POST.has(r.to) ? " and c.post_id is not null" : ""})`)
    .join(" or ")})`,
);
const target = sql.raw(`case c.pipeline_state ${entries.map(([state, r]) => `when ${lit(state)} then ${lit(r.to)}`).join(" ")} else c.status end`);

/**
 * Correct the status of the rows matching `scope` (a condition on alias c; all rows without one) whose status
 * contradicts their pipeline state. Returns the ids changed. Never fails the caller's work: callers catch and log.
 */
export async function syncCalendarStatus(db: Db, scope?: SQL): Promise<string[]> {
  const rows = await db.execute(sql`
    update seo_editorial_calendar c set status = ${target}, updated_at = now()
    where ${contradiction} ${scope ? sql`and ${scope}` : sql``}
    returning c.id`);
  return rowsOf<{ id: string }>(rows).map((r) => String(r.id));
}
