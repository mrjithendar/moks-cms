import type { Actor } from "../posts";
import { trashTopicOrItem } from "./trash";

/**
 * Calendar → Delete (and bulk Delete) since D-220 (KAN-106): the item goes to the trash with its topic and its article,
 * draft or published (trash.ts trashTopicOrItem). A post the calendar scheduled goes back to draft first. Restore and
 * Delete forever are on Topics → More → Trash, and in Posts → Trash for the article (both directions follow each other).
 *
 * Before D-220 (D-203, KAN-56) the item was dropped for good, its open drafts closed and only a never-live post trashed.
 */

export type CalendarDeleteResult = {
  /** The article moved to the trash, if any. */
  trashedPostId: string | null;
  /** Always null since D-220: a live article goes to the trash too. Kept for callers that read it. */
  keptPostId: null;
  /** Always empty since D-220: drafts stay, to come back with a restore. */
  closedDraftIds: string[];
};

/** A person deletes a calendar item: to the trash, with its topic and article. `why` is kept for the callers' wording. */
export async function removeFromCalendar(id: string, actor: Actor, why: string): Promise<CalendarDeleteResult & { unscheduled: boolean }> {
  void why;
  const r = await trashTopicOrItem({ itemId: id }, actor);
  return { trashedPostId: r.postId, keptPostId: null, closedDraftIds: [], unscheduled: r.unscheduled ?? false };
}
