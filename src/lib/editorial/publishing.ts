import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import { recordEditorialPublishHeld } from "../metrics";
import { publishIssues, updatePost } from "../posts";
import { AUTOMATION, automationActor, MAX_PUBLISH_ATTEMPTS, moveTo, publishBackoffMs } from "./pipeline";
import type { EditorialSettings } from "./settings";

/**
 * The calendar side of the publish tick (posts.ts publishDuePosts, D-148). For a due post that automation scheduled:
 * - paused: not published; it stays scheduled and goes out after Resume (with the check below);
 * - after a failed attempt: waits for its backoff time;
 * - checked again as strictly as publishing (and its cover): a post that no longer passes goes back to draft with
 *   validation_failed, never out half-ready.
 * Posts a person scheduled are published as before. After any calendar post is published its item is updated at
 * once (state, status, time).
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

export type Gate = "go" | "skip" | "held";

/** Whether the publish tick may publish this automation-scheduled post now. */
export async function automaticPublishGate(item: DueCalendarItem, settings: EditorialSettings, now: Date): Promise<Gate> {
  if (item.origin !== "automation") return "go";
  const db = await getDb();
  if (settings.paused) {
    await db.execute(sql`update seo_editorial_calendar set pipeline_note = ${`Due, but automatic publishing is paused${settings.pauseReason ? `: ${settings.pauseReason}` : ""}. It goes out after Resume.`} where id = ${item.id}`);
    return "skip";
  }
  if (item.nextPublishAt && Date.parse(item.nextPublishAt) > now.getTime()) return "skip";
  const issues = await publishIssues(item.postId);
  const [post] = rowsOf<{ featured: boolean; author_id: string }>(await db.execute(sql`select (featured_image is not null) as featured, author_id from post where id = ${item.postId}`));
  if (post && !post.featured) issues.push("The post has no cover image.");
  if (!issues.length) return "go";
  const actor = await automationActor(db, [item.ownerId, post?.author_id]);
  await updatePost(actor, item.postId, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
  await db.execute(sql`update seo_editorial_calendar set schedule_origin = null, updated_at = now() where id = ${item.id}`);
  await moveTo(item.id, "validation_failed", { actor: AUTOMATION, db, note: `Not published at its time: ${issues.join(" · ")}`.slice(0, 1000), detail: { issues: issues.slice(0, 20) } });
  await audit({ id: null, label: AUTOMATION }, "seo.calendar.publish_held", item.id, { postId: item.postId, issues: issues.slice(0, 20) });
  recordEditorialPublishHeld();
  return "held";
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
  await db.execute(sql`update seo_editorial_calendar set publish_attempts = ${attempts}, next_publish_at = null, last_publish_error = ${message}, schedule_origin = null where id = ${item.id}`);
  await moveTo(item.id, "publish_failed", { actor: AUTOMATION, db, note: `Publishing failed ${attempts} times: ${message}`.slice(0, 1000) });
  await audit({ id: null, label: AUTOMATION }, "seo.calendar.publish_failed", item.id, { postId: item.postId, attempts, error: message });
}
