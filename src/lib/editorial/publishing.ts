import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import { updatePost } from "../posts";
import { AUTOMATION, automationActor, MAX_PUBLISH_ATTEMPTS, moveTo, OPEN_STATES, publishBackoffMs } from "./pipeline";

/**
 * The calendar side of the publish tick (posts.ts publishDuePosts). Which due posts are calendar posts, what happens to
 * an item once its post went live, and the waiting between failed attempts. Whether a due calendar post may go out
 * is eligibility.ts's (D-181: validated topic, complete article, checks, visual audit, a person's approval, a confirmed
 * schedule, no other publication), and publication.ts publishes it.
 */
export type DueCalendarItem = { id: string; postId: string; origin: string | null; nextPublishAt: string | null; attempts: number; ownerId: string | null };

export async function dueCalendarItems(postIds: string[]): Promise<Map<string, DueCalendarItem>> {
  if (!postIds.length) return new Map();
  const db = await getDb();
  const rows = rowsOf<{ id: string; post_id: string; schedule_origin: string | null; next_publish_at: string | null; publish_attempts: number; owner_id: string | null }>(
    await db.execute(sql`
      select id, post_id, schedule_origin, next_publish_at, publish_attempts, owner_id from seo_editorial_calendar
      where post_id = any(${`{${postIds.join(",")}}`}::uuid[]) and status <> 'dropped'`),
  );
  return new Map(rows.map((r) => [r.post_id, { id: r.id, postId: r.post_id, origin: r.schedule_origin, nextPublishAt: r.next_publish_at ? new Date(r.next_publish_at).toISOString() : null, attempts: Number(r.publish_attempts), ownerId: r.owner_id }]));
}

/** After a calendar post went live: its item follows at once (status, time, state). */
export async function calendarPublished(postId: string): Promise<void> {
  const db = await getDb();
  const items = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_editorial_calendar c set status = 'published', published_at = p.published_at, publish_attempts = 0, next_publish_at = null,
        last_publish_error = null, updated_at = now()
      from post p where p.id = c.post_id and c.post_id = ${postId} and p.status = 'published' and c.status <> 'dropped' returning c.id`),
  );
  for (const { id } of items) await moveTo(id, "published", { actor: AUTOMATION, db, note: null });
}

/**
 * Publishing failed with an error (not a check): retry with backoff; after MAX_PUBLISH_ATTEMPTS the post goes back to
 * draft and the item to publish_failed, so it is never retried forever or published unseen later.
 */
export async function calendarPublishFailed(item: DueCalendarItem, error: unknown, now: Date): Promise<void> {
  const db = await getDb();
  const attempts = item.attempts + 1;
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  if (attempts < MAX_PUBLISH_ATTEMPTS) {
    const next = new Date(now.getTime() + publishBackoffMs(attempts));
    await db.execute(sql`update seo_editorial_calendar set publish_attempts = ${attempts}, next_publish_at = ${next.toISOString()}, last_publish_error = ${message} where id = ${item.id}`);
    log.warn("publishing a calendar post failed; will retry", { operation: "editorial_publish", outcome: "retry", err: error });
    return;
  }
  try {
    const actor = await automationActor(db, [item.ownerId]);
    await updatePost(actor, item.postId, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
  } catch (err) {
    log.warn("could not put a failed post back to draft", { operation: "editorial_publish", err });
  }
  // An item automation scheduled goes back to it; one a person scheduled stays theirs.
  await db.execute(sql`
    update seo_editorial_calendar set publish_attempts = ${attempts}, next_publish_at = null, last_publish_error = ${message},
      schedule_origin = case when schedule_origin = 'automation' then null else schedule_origin end
    where id = ${item.id}`);
  await moveTo(item.id, "publish_failed", { actor: AUTOMATION, db, from: OPEN_STATES, note: `Publishing failed ${attempts} times: ${message}`.slice(0, 1000) });
  await audit({ id: null, label: AUTOMATION }, "seo.calendar.publish_failed", item.id, { postId: item.postId, attempts, error: message });
}
