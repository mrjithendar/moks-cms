import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { auditSafe } from "../audit";
import { CallbackError } from "../seo-agent/callbacks";
import type { Actor } from "../posts";

/**
 * D-220 (KAN-106, owner rule 2026-12-13): a topic, its calendar item and its article share the trash.
 *
 *   article to the trash (Posts, the editor, the API, Topics or Calendar → Delete)  → its item and topic to the trash
 *   article restored from the trash                                                 → its item and topic come back
 *   article deleted forever from the trash                                          → its item and topic deleted for good
 *   topic deleted / restored / deleted forever (Topics; Calendar → Delete)          → the same, through its article
 *
 * The post side is the source of truth: Topics and Calendar act on a topic's article through trashPost / restorePost /
 * deletePostPermanently (posts.ts), which call back here. A topic or item without an article is moved here directly.
 *
 * In the trash a calendar item is dropped (hidden everywhere, as a deleted item, its event off the connected calendar),
 * with `trashed_at` and `trashed_state` (status, pipeline state, date, time) to come back to; a topic has status
 * `trashed` and `trashed_status` (what it goes back to). Deleted for good: the item stays dropped without the trash
 * marks; the topic becomes `deleted` (kept, so topic discovery does not suggest it again).
 *
 * Drafts (seo_drafts) are not touched: the review queue leaves out drafts of a trashed post (D-218) and shows them again
 * after a restore.
 */

const AUTOMATION_NOTE_TRASHED = "Moved to the trash with its article.";
type TrashRules = { requireApproval?: boolean };
type ItemState = { status: string; pipeline_state: string | null; target_date: string | null; target_time: string | null; schedule_origin: string | null; scheduled_by: string | null };

async function pushSoon(ids: string[]) {
  if (!ids.length) return;
  const { pushItemSoon } = await import("../calendars/sync");
  for (const id of ids) pushItemSoon(id);
}

/**
 * Moves calendar items (not already deleted or in the trash) and their topics to the trash. Returns the item ids.
 * Writes only through `db`, so a caller's transaction commits them with its own change; the connected calendar is told
 * afterwards (`trashItems`, or `afterPostTrashCommitted` for a post).
 */
async function trashItemsIn(db: Db, where: ReturnType<typeof sql>, actor: Actor, rules: TrashRules = {}): Promise<string[]> {
  const items = rowsOf<ItemState & { id: string }>(
    await db.execute(sql`select id, status, pipeline_state, target_date::text, target_time::text, schedule_origin, scheduled_by from seo_editorial_calendar c
      where ${where} and c.status <> 'dropped' and c.trashed_at is null`),
  );
  const { moveTo } = await import("./pipeline");
  for (const it of items) {
    const state: ItemState = { status: it.status, pipeline_state: it.pipeline_state, target_date: it.target_date, target_time: it.target_time, schedule_origin: it.schedule_origin, scheduled_by: it.scheduled_by };
    await db.execute(sql`update seo_editorial_calendar set status = 'dropped', trashed_at = now(), trashed_state = ${JSON.stringify(state)}::jsonb, updated_at = now() where id = ${it.id}`);
    await moveTo(it.id, "cancelled", { actor: actor.label, db, note: AUTOMATION_NOTE_TRASHED, ...rules });
  }
  if (items.length) await trashTopicsOf(db, items.map((i) => i.id));
  return items.map((i) => i.id);
}

export async function trashItems(db: Db, where: ReturnType<typeof sql>, actor: Actor): Promise<string[]> {
  const ids = await trashItemsIn(db, where, actor);
  await pushSoon(ids);
  return ids;
}

async function trashTopicsOf(db: Db, itemIds: string[]) {
  await db.execute(sql`
    update seo_topic_candidates set trashed_status = status, status = 'trashed', trashed_at = now(), validation_claimed_by = null, schedule_claimed_by = null, updated_at = now()
    where calendar_id in (${sql.join(itemIds.map((i) => sql`${i}::uuid`), sql`, `)}) and status not in ('trashed', 'deleted')`);
}

/** Brings calendar items in the trash, and their topics, back as they were. Writes only through `db`, as trashItemsIn. */
async function restoreItemsIn(db: Db, where: ReturnType<typeof sql>, actor: Actor): Promise<string[]> {
  const items = rowsOf<{ id: string; trashed_state: ItemState | string | null }>(await db.execute(sql`select id, trashed_state from seo_editorial_calendar c where ${where} and c.trashed_at is not null`));
  for (const it of items) {
    const s = (typeof it.trashed_state === "string" ? JSON.parse(it.trashed_state) : it.trashed_state) as ItemState | null;
    await db.execute(sql`
      update seo_editorial_calendar set status = ${s?.status ?? "approved"}, pipeline_state = ${s?.pipeline_state ?? "calendar_created"}, pipeline_note = ${"Restored from the trash."},
        target_date = ${s?.target_date ?? null}::date, target_time = ${s?.target_time ?? null}::time, schedule_origin = ${s?.schedule_origin ?? null}, scheduled_by = ${s?.scheduled_by ?? null},
        trashed_at = null, trashed_state = null, pipeline_at = now(), updated_at = now()
      where id = ${it.id}`);
    await db.execute(sql`insert into seo_calendar_events (calendar_id, state, from_state, note, actor) values (${it.id}, ${s?.pipeline_state ?? "calendar_created"}, 'cancelled', 'Restored from the trash.', ${actor.label})`);
  }
  if (items.length) {
    await db.execute(sql`
      update seo_topic_candidates set status = coalesce(trashed_status, 'scheduled'), trashed_status = null, trashed_at = null, updated_at = now()
      where calendar_id in (${sql.join(items.map((i) => sql`${i.id}::uuid`), sql`, `)}) and status = 'trashed'`);
  }
  return items.map((i) => i.id);
}

async function restoreItems(db: Db, where: ReturnType<typeof sql>, actor: Actor): Promise<string[]> {
  const ids = await restoreItemsIn(db, where, actor);
  await pushSoon(ids);
  return ids;
}

/** Deletes for good: items stay dropped without the trash marks, their topics become deleted. Writes only through `db`. */
async function purgeItemsIn(db: Db, where: ReturnType<typeof sql>, actor: Actor, rules: TrashRules = {}): Promise<string[]> {
  const items = rowsOf<{ id: string; status: string }>(await db.execute(sql`select id, status from seo_editorial_calendar c where ${where}`));
  if (!items.length) return [];
  const { moveTo } = await import("./pipeline");
  for (const it of items) {
    if (it.status !== "dropped") await moveTo(it.id, "cancelled", { actor: actor.label, db, note: "Deleted for good with its article.", ...rules });
  }
  const ids = sql.join(items.map((i) => sql`${i.id}::uuid`), sql`, `);
  await db.execute(sql`update seo_editorial_calendar set status = 'dropped', trashed_at = null, trashed_state = null, target_date = null, target_time = null, updated_at = now() where id in (${ids})`);
  await db.execute(sql`
    update seo_topic_candidates set status = 'deleted', trashed_status = null, trashed_at = null, decided_at = now(), explanation = ${`Deleted for good by ${actor.label}.`}, updated_at = now()
    where calendar_id in (${ids}) and status <> 'deleted'`);
  return items.map((i) => i.id);
}

async function purgeItems(db: Db, where: ReturnType<typeof sql>, actor: Actor): Promise<string[]> {
  const ids = await purgeItemsIn(db, where, actor);
  await pushSoon(ids);
  return ids;
}

// --- called by posts.ts -------------------------------------------------------------------------------------------
//
// KAN-188 finding 6: posts.ts runs these inside the transaction that moves the post itself, passing it as `db`, so the
// post, its calendar item and its topic change together or not at all. The connected calendar and the audit entry
// follow once that transaction has committed (afterPostTrashCommitted).

type PostTrashStep = "trash" | "restore" | "delete";

/** Read before the transaction opens: the settings the follow-up needs (nothing may wait on a second connection inside it). */
export async function trashRules(): Promise<TrashRules> {
  const { getEditorialSettings } = await import("./settings");
  return { requireApproval: (await getEditorialSettings()).requireApproval };
}

/** With an article going to the trash: its items and topics follow. */
export async function afterPostTrashed(postId: string, actor: Actor, db?: Db, rules: TrashRules = {}): Promise<string[]> {
  return trashItemsIn(db ?? (await getDb()), sql`c.post_id = ${postId}`, actor, rules);
}

/** With an article coming back from the trash: its items and topics come back. */
export async function afterPostRestored(postId: string, actor: Actor, db?: Db): Promise<string[]> {
  return restoreItemsIn(db ?? (await getDb()), sql`c.post_id = ${postId}`, actor);
}

/** Before an article is deleted for good (the post row goes; calendar.post_id would be cleared). */
export async function beforePostDeletedForever(postId: string, actor: Actor, db?: Db, rules: TrashRules = {}): Promise<string[]> {
  return purgeItemsIn(db ?? (await getDb()), sql`c.post_id = ${postId}`, actor, rules);
}

const POST_STEP_AUDIT: Record<PostTrashStep, string> = { trash: "editorial.trash.with_post", restore: "editorial.restore.with_post", delete: "editorial.delete.with_post" };

/** After the transaction committed: the connected calendar hears of the items, and the move is audited. Never throws. */
export async function afterPostTrashCommitted(step: PostTrashStep, postId: string, calendarIds: string[], actor: Actor): Promise<void> {
  if (!calendarIds.length) return;
  await pushSoon(calendarIds).catch(() => {});
  await auditSafe({ id: actor.id, label: actor.label }, POST_STEP_AUDIT[step], postId, { calendarIds });
}

// --- Topics and Calendar -------------------------------------------------------------------------------------------

/** `item_gone`: the item was deleted from the calendar before D-220 (dropped, not in the trash); the topic still points at it. */
type Linked = { topic_id: string | null; topic_status: string | null; item_id: string | null; item_trashed: boolean; item_gone: boolean; post_id: string | null; post_trashed: boolean };

async function linkedOf(db: Db, by: { topicId?: string; itemId?: string }): Promise<Linked | null> {
  const [r] = rowsOf<Linked>(
    await db.execute(
      by.topicId
        ? sql`select t.id as topic_id, t.status as topic_status, c.id as item_id, (c.trashed_at is not null) as item_trashed, coalesce(c.status = 'dropped' and c.trashed_at is null, false) as item_gone, p.id as post_id, (p.deleted_at is not null) as post_trashed
            from seo_topic_candidates t left join seo_editorial_calendar c on c.id = t.calendar_id left join post p on p.id = c.post_id where t.id = ${by.topicId}`
        : sql`select t.id as topic_id, t.status as topic_status, c.id as item_id, (c.trashed_at is not null) as item_trashed, coalesce(c.status = 'dropped' and c.trashed_at is null, false) as item_gone, p.id as post_id, (p.deleted_at is not null) as post_trashed
            from seo_editorial_calendar c left join post p on p.id = c.post_id
            left join lateral (select id, status from seo_topic_candidates where calendar_id = c.id order by updated_at desc limit 1) t on true where c.id = ${by.itemId}`,
    ),
  );
  return r ?? null;
}

export type TrashResult = { trashed: true; postId: string | null; calendarId: string | null; unscheduled?: boolean };

/**
 * Topics → Delete and Calendar → Delete: to the trash with its calendar item and its article (draft or published: a
 * published article leaves the site until it is restored). A post the calendar scheduled goes back to draft first, so
 * a restore never publishes it by surprise.
 */
export async function trashTopicOrItem(by: { topicId?: string; itemId?: string }, actor: Actor): Promise<TrashResult> {
  const db = await getDb();
  const found = await linkedOf(db, by);
  if (!found || (by.topicId && !found.topic_id) || (by.itemId && found.item_gone)) throw new CallbackError(by.topicId ? "Topic not found." : "Calendar item not found.", 404, "not_found");
  if (found.topic_status === "trashed" || found.topic_status === "deleted" || (by.itemId && found.item_trashed)) throw new CallbackError("Already in the trash.", 409, "conflict");
  // KAN-116: a topic whose calendar item was already deleted (before D-220) goes to the trash alone; the deleted item and
  // any article it kept (a published one stayed on the site) are left as they are.
  const l: Linked = found.item_gone ? { ...found, item_id: null, item_trashed: false, post_id: null, post_trashed: false } : found;
  let unscheduled = false;
  if (l.item_id && !l.item_trashed) {
    const { holdScheduledPost } = await import("../seo-intel/calendar-schedule");
    unscheduled = await holdScheduledPost(l.item_id, actor, "Moved to the trash (Topics or Calendar → Delete).");
  }
  if (l.post_id && !l.post_trashed) {
    const { trashPost } = await import("../posts");
    await trashPost(actor, l.post_id); // → afterPostTrashed: the item and topic follow
  } else if (l.item_id && !l.item_trashed) {
    await trashItems(db, sql`c.id = ${l.item_id}`, actor);
  }
  if (l.topic_id) {
    // A topic without a calendar item, or one whose item was already gone.
    await db.execute(sql`update seo_topic_candidates set trashed_status = status, status = 'trashed', trashed_at = now(), validation_claimed_by = null, schedule_claimed_by = null, updated_at = now()
      where id = ${l.topic_id} and status not in ('trashed', 'deleted')`);
  }
  await auditSafe({ id: actor.id, label: actor.label }, "editorial.trash", l.topic_id ?? l.item_id ?? "", { calendarId: l.item_id, postId: l.post_id, unscheduled });
  return { trashed: true, postId: l.post_id, calendarId: l.item_id, unscheduled };
}

/** Topics → Trash → Restore: the topic, its calendar item and its article come back. */
export async function restoreTopic(topicId: string, actor: Actor): Promise<void> {
  const db = await getDb();
  const l = await linkedOf(db, { topicId });
  if (!l?.topic_id) throw new CallbackError("Topic not found.", 404, "not_found");
  if (l.topic_status !== "trashed") throw new CallbackError("This topic is not in the trash.", 409, "conflict");
  if (l.post_id && l.post_trashed) {
    const { restorePost } = await import("../posts");
    await restorePost(actor, l.post_id); // → afterPostRestored
  } else if (l.item_id && l.item_trashed) await restoreItems(db, sql`c.id = ${l.item_id}`, actor);
  await db.execute(sql`update seo_topic_candidates set status = coalesce(trashed_status, 'new'), trashed_status = null, trashed_at = null, updated_at = now() where id = ${topicId} and status = 'trashed'`);
  await auditSafe({ id: actor.id, label: actor.label }, "editorial.restore", topicId, { calendarId: l.item_id, postId: l.post_id });
}

/** Topics → Trash → Delete forever: the topic, its calendar item and its article are deleted for good. */
export async function deleteTopicForever(topicId: string, actor: Actor): Promise<void> {
  const db = await getDb();
  const l = await linkedOf(db, { topicId });
  if (!l?.topic_id) throw new CallbackError("Topic not found.", 404, "not_found");
  if (l.topic_status !== "trashed") throw new CallbackError("Move the topic to the trash first.", 409, "conflict");
  if (l.post_id && l.post_trashed) {
    const { deletePostPermanently } = await import("../posts");
    await deletePostPermanently(actor, l.post_id); // → beforePostDeletedForever
  } else if (l.item_id) await purgeItems(db, sql`c.id = ${l.item_id}`, actor);
  await db.execute(sql`update seo_topic_candidates set status = 'deleted', trashed_status = null, trashed_at = null, decided_at = now(), explanation = ${`Deleted for good by ${actor.label}.`}, updated_at = now() where id = ${topicId} and status <> 'deleted'`);
  await auditSafe({ id: actor.id, label: actor.label }, "editorial.delete_forever", topicId, { calendarId: l.item_id, postId: l.post_id });
}
