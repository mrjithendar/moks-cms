import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { blockingFlag } from "../editorial/draft-flags";
import { PostError, publishPost, updatePost, type Actor } from "../posts";
import { CalendarError, isOutline } from "./calendar";
import { isDay } from "./sqlutil";

/**
 * Scheduling an editorial calendar item by hand (owner decision 2026-11-18, docs/seo/DECISIONS.md D-94): the person
 * who picks a date and time schedules the item's draft post to publish then, exactly as the editor's Schedule button
 * would (publishPost with a future date, in their name); the CMS's own scheduler publishes it when the time comes.
 * Scheduling is the person's approval of the draft as it is, so:
 *
 * - only a person's request reaches this module (the calendar's schedule route, Delete, Improve); automatic
 *   scheduling is the editorial pipeline's, under the admin's publishing policy (lib/editorial/pipeline.ts, D-148);
 * - only a draft that exists and that they could read is scheduled: a post with real content (not the generated
 *   outline) whose SEO-agent draft has no fact-check errors. Otherwise the date is kept with a note saying why the
 *   post is not scheduled yet, and nothing is published;
 * - the time must be in the future: publishing now stays the editor's Publish button;
 * - unscheduling (or deleting the item, or improving its draft) puts a scheduled post back to draft.
 *
 * Scheduling or unscheduling by hand hands the item's schedule to people (schedule_origin "person"): the automation
 * never schedules it again by itself.
 *
 * D-181: the save that schedules the post passes the publication requirements (lib/editorial/eligibility.ts: a
 * validated topic, checks, visual audit, no other publication). An admin's Schedule records their approval of the
 * post as it is; anyone else's needs an admin's current approval. When a requirement fails the date is kept and the
 * note lists what is missing.
 */

/** A scheduled time must be at least this far ahead, so it can never mean "publish now". */
const MIN_LEAD_MS = 2 * 60_000;

/** The instant a date and optional time (the editorial time zone: site.json timeZone) stands for. */
export async function publishAtOf(date: string, time: string | null): Promise<Date> {
  const { publishAtOf: at } = await import("../editorial/pipeline");
  return at(date, time);
}

type ItemRow = {
  id: string;
  status: string;
  target_date: string | null;
  target_time: string | null;
  schedule_origin: string | null;
  post_id: string | null;
  post_status: string | null;
  post_body: string | null;
  post_published_at: string | null;
  agent_errors: number;
};

async function itemRow(id: string): Promise<ItemRow> {
  const db = await getDb();
  const [row] = rowsOf<ItemRow>(
    await db.execute(sql`
      select c.id, c.status, c.target_date::text as target_date, c.target_time::text as target_time, c.schedule_origin,
        c.post_id, p.status as post_status, p.body as post_body, p.published_at as post_published_at,
        coalesce((select count(*)::int from seo_drafts d, jsonb_array_elements(d.flags) f
          where d.id = (select id from seo_drafts where calendar_id = c.id and kind in ('new_article', 'git_import') order by created_at desc limit 1)
            and ${blockingFlag}), 0) as agent_errors
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      where c.id = ${id} and c.status <> 'dropped'`),
  );
  if (!row) throw new CalendarError("Calendar item not found.", 404);
  return row;
}

async function note(id: string, text: string | null, scheduledBy: string | null) {
  const db = await getDb();
  await db.execute(sql`update seo_editorial_calendar set schedule_note = ${text}, scheduled_by = ${scheduledBy}, updated_at = now() where id = ${id}`);
}

/** `queued` (D-192): it waits only for images, checks or its draft; the request is recorded and it is scheduled once they clear. */
export type ScheduleResult = { scheduled: boolean; publishAt: string; note: string | null; queued?: boolean };

/**
 * Set the item's date and time and, when its draft is ready, schedule the post to publish then. The date is kept
 * either way; `note` says why the post was not scheduled.
 */
export async function scheduleItem(id: string, actor: Actor, date: string, time: string | null, now = new Date()): Promise<ScheduleResult> {
  if (!isDay(date)) throw new CalendarError("Use a date as YYYY-MM-DD.", 400);
  if (time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new CalendarError("Use a time as HH:MM (24-hour).", 400);
  const when = await publishAtOf(date, time);
  if (when.getTime() < now.getTime() + MIN_LEAD_MS) throw new CalendarError("Pick a time in the future. To publish now, use Publish in the post editor.", 400);
  const item = await itemRow(id);
  if (item.status === "published" || item.post_status === "published") throw new CalendarError("This item is already published.", 409);
  const db = await getDb();
  // A date a person picks is theirs: the automation never schedules this item by itself afterwards (D-148).
  await db.execute(sql`update seo_editorial_calendar set target_date = ${date}::date, target_time = ${time}::time, schedule_origin = 'person', updated_at = now() where id = ${id}`);
  const publishAt = when.toISOString();

  // Only a reason about a written draft is stored (the calendar shows it until the next Schedule); "no draft yet" and
  // "not written yet" follow from the draft's state, which the calendar shows as it changes.
  const wait = async (why: string, store = true) => {
    await note(id, store ? why : null, actor.id);
    return { scheduled: false, publishAt, note: why };
  };
  // D-282 (KAN-104 D): a post already scheduled that cannot be moved keeps its old time, and so does the item; saving
  // the new date alone left the calendar showing one date while the post went out at another.
  const wasScheduled = item.post_status === "scheduled";
  const keepOld = async (why: string) => {
    await db.execute(sql`update seo_editorial_calendar set target_date = ${item.target_date}::date, target_time = ${item.target_time}::time, schedule_origin = ${item.schedule_origin}, updated_at = now() where id = ${id}`);
    const text = `${why} The new date was not saved: the post stays scheduled for its old time.`.slice(0, 1000);
    await note(id, text, actor.id);
    return { scheduled: false, publishAt: item.post_published_at ? new Date(item.post_published_at).toISOString() : publishAt, note: text };
  };
  if (!item.post_id || !item.post_status) return wait("No draft yet. Generate the draft, review it, then press Schedule again.", false);
  if (isOutline(item.post_body)) return wait("The draft is not written yet. When it is ready, review it, then press Schedule again.", false);
  if (!["draft", "review", "scheduled"].includes(item.post_status)) return wait(`The post is ${item.post_status}; it was not scheduled.`);
  if (item.agent_errors > 0) return (wasScheduled ? keepOld : wait)(`The draft has ${item.agent_errors} fact-check error(s). Fix them in the editor and mark each one fixed there, then press Schedule again.`);
  try {
    // The publication requirements (D-181) apply: posts.ts updatePost checks them; an admin's Schedule is their approval.
    const saved = await publishPost(actor, item.post_id, { publishedAt: publishAt }, { approvalSource: "schedule" }, now);
    if (saved.queued) {
      // The request goes out at the new time once its waits clear; until then the post must not go out at the old one.
      if (wasScheduled) await updatePost(actor, item.post_id, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
      return { ...(await wait(wasScheduled ? `${saved.queued.message} The post was taken off its old time meanwhile.` : saved.queued.message)), queued: true };
    }
  } catch (e) {
    const why = e instanceof PostError ? `The post is not ready to publish: ${[e.message, ...(e.issues ?? [])].join(" · ")}` : null;
    if (wasScheduled) {
      const kept = await keepOld(why ?? "The post could not be moved.");
      if (why) return kept;
      throw e;
    }
    if (why) return wait(why.slice(0, 1000));
    throw e;
  }
  await note(id, null, actor.id);
  await db.execute(sql`update seo_editorial_calendar set schedule_origin = 'person', publish_attempts = 0, next_publish_at = null, last_publish_error = null where id = ${id}`);
  const { moveTo } = await import("../editorial/pipeline");
  await moveTo(id, "scheduled", { actor: actor.label, db, note: null, detail: { publishAt, by: "person" } });
  return { scheduled: true, publishAt, note: null };
}

/** Clear the item's date; a post this calendar scheduled goes back to draft (never published). */
export async function unscheduleItem(id: string, actor: Actor): Promise<{ unscheduled: boolean }> {
  const item = await itemRow(id);
  if (item.status === "published" || item.post_status === "published") throw new CalendarError("This item is already published.", 409);
  if (item.post_id && item.post_status === "scheduled") await updatePost(actor, item.post_id, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
  const db = await getDb();
  await db.execute(sql`update seo_editorial_calendar set target_date = null, target_time = null, scheduled_by = null, schedule_note = null, schedule_origin = 'person', updated_at = now() where id = ${id}`);
  // Back to "drafted": the pipeline checks images and content again; a person now controls when it publishes.
  const { moveTo } = await import("../editorial/pipeline");
  const written = item.post_id && item.post_status && !isOutline(item.post_body);
  await moveTo(id, written ? "article_drafted" : "calendar_created", { actor: actor.label, db, note: "Unscheduled by a person.", from: ["scheduled", "content_validated", "validation_failed", "publish_failed"] });
  return { unscheduled: true };
}

/** Before its draft is rewritten (Regenerate/Improve) or the item is deleted: a scheduled post goes back to draft, the date stays. */
export async function holdScheduledPost(id: string, actor: Actor, why: string): Promise<boolean> {
  const item = await itemRow(id);
  if (!item.post_id || item.post_status !== "scheduled") return false;
  await updatePost(actor, item.post_id, { status: "draft" }, { reason: "unschedule", incompleteDrafts: true });
  await note(id, why, null);
  return true;
}
