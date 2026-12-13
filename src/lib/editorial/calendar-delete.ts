import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { pushItemSoon } from "../calendars/sync";
import { deleteItem } from "../seo-intel/calendar";
import { holdScheduledPost } from "../seo-intel/calendar-schedule";
import { trashPost, type Actor } from "../posts";

/**
 * Deleting a calendar item takes what belongs to it with it (D-203, KAN-56).
 *
 * - The item is dropped as before (hidden; its fingerprint stays, so topic discovery does not add it again).
 * - Its open drafts are rejected, also one still being written: the flow writing it is then refused when it saves
 *   (saveDraft writes only generating, ready and failed drafts), so nothing lands in a trashed post. A draft that is
 *   already publishing is left alone.
 * - Its post goes to the trash in Posts, where it can be restored, unless it is or was live: deleting a calendar item
 *   never takes an article off the site. A post the calendar scheduled has already been put back to draft by the
 *   caller (holdScheduledPost); its publish time is still in the future, so it counts as never published.
 *
 * This module is the only editorial code that trashes a post, and only through trashPost (tests/seo-intel-cms.test.ts).
 * removeFromCalendar is what a person's delete does (Calendar → Delete, and Topics → Delete since D-213, KAN-63).
 */

export const CLOSED_REASON = "The calendar item was deleted.";

const OPEN_DRAFT_STATUSES = ["generating", "ready_for_review", "generation_failed", "scheduled"] as const;

export type CalendarDeleteResult = {
  /** The post moved to the trash, if any. */
  trashedPostId: string | null;
  /** A live (or once-live) post that was kept, if any. */
  keptPostId: string | null;
  /** Drafts closed with CLOSED_REASON. */
  closedDraftIds: string[];
};

type Linked = { post_id: string | null; status: string | null; published_at: Date | string | null; deleted_at: Date | string | null };

/** Live now, or live once (a past publish time on a post that is not waiting to be published). */
export function wasLive(post: { status: string | null; published_at: Date | string | null }, now = new Date()): boolean {
  if (post.status === "published") return true;
  if (post.status === "scheduled" || post.published_at == null) return false;
  return new Date(post.published_at).getTime() <= now.getTime();
}

export async function deleteCalendarItem(id: string, actor: Actor, now = new Date()): Promise<CalendarDeleteResult> {
  const db = await getDb();
  const [linked] = rowsOf<Linked>(
    await db.execute(sql`select c.post_id, p.status, p.published_at, p.deleted_at
      from seo_editorial_calendar c left join post p on p.id = c.post_id
      where c.id = ${id} and c.status <> 'dropped'`),
  );
  await deleteItem(id, actor.label); // 404 when the item does not exist or is already deleted
  const closed = rowsOf<{ id: string }>(
    await db.execute(sql`update seo_drafts set status = 'rejected', reject_reason = ${CLOSED_REASON}, decided_by = ${actor.label},
        decided_by_id = ${actor.id}, decided_at = now(), updated_at = now()
      where calendar_id = ${id} and status in (${sql.join(OPEN_DRAFT_STATUSES.map((s) => sql`${s}`), sql`, `)})
      returning id`),
  );
  const result: CalendarDeleteResult = { trashedPostId: null, keptPostId: null, closedDraftIds: closed.map((r) => r.id) };
  const postId = linked?.post_id ?? null;
  if (!postId || linked?.deleted_at != null || linked?.status == null) return result;
  if (wasLive(linked, now)) {
    result.keptPostId = postId;
    return result;
  }
  await trashPost(actor, postId);
  result.trashedPostId = postId;
  return result;
}

/**
 * A person deletes a calendar item (the calendar's Delete, and Topics → Delete for a topic on the calendar, D-213): a
 * post the calendar scheduled goes back to draft first, then deleteCalendarItem, then its event leaves the connected
 * calendar. `why` is the note on the unscheduled post.
 */
export async function removeFromCalendar(id: string, actor: Actor, why: string): Promise<CalendarDeleteResult & { unscheduled: boolean }> {
  const unscheduled = await holdScheduledPost(id, actor, why);
  const removed = await deleteCalendarItem(id, actor);
  pushItemSoon(id); // removes its event from the connected calendar
  return { unscheduled, ...removed };
}
