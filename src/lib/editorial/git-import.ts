import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import type { Actor } from "../posts";

/**
 * Articles pushed from the site's Git repository (D-199, KAN-45): PUT /api/v1/posts/by-path, which jithendar.com's
 * `content` workflow calls on every push to master (scripts/push-content.py).
 *
 * A new article is not a plain draft in Admin → Posts any more. It enters the editorial calendar with source `git`,
 * linked to its post, at "Drafted, images pending" (`article_drafted`): the text is the author's, so nothing is
 * researched or written. From there it takes the calendar's own path (pipeline.ts):
 *   add_images_to_draft_flow adds the cover and the owner's diagrams and illustrations, only where the article has none
 *   (draft-images.ts planImages: images already in the body are recorded as they are, never replaced)
 *   → the quality check (fact check, rules, image audit), always, even while the quality gate is off for other items
 *   → "Ready for review", where a person approves it, or "Validation failed" with the reasons.
 * Until it is ready for review the post is hidden from the Posts list (`hiddenFromPosts`): it is in the calendar only.
 *
 * Owner decisions (KAN-45, 2026-12-13):
 * - the topic counts as validated (`validation_override_reason` "source: git"): the author chose it;
 * - `schedule_origin = 'person'`: automation never schedules or publishes it, whatever the publishing policy;
 * - images are only added, never replaced; a pushed image the audit fails is a finding for the author;
 * - a second push of the same article updates the same item and puts back the images made for it (`afterGitUpdate`).
 *
 * The images are recorded against a `seo_drafts` row of kind `git_import` (seo_draft_images needs a draft): it is
 * `superseded` from the start, so no review queue, count or digest shows it.
 */

export const GIT_SOURCE = "git";
export const GIT_DRAFT_KIND = "git_import";

/** The states in which a Git item is still being prepared: its post is not listed in Posts yet. */
export const GIT_PREPARING_STATES = ["article_drafted", "images_generated", "image_generation_failed", "validation_failed"] as const;

/** One calendar item per article file: a second push finds it again. */
export const gitFingerprint = (collection: string, slug: string) => `git:${collection}/${slug}`;

export const GIT_VALIDATION_REASON = "source: git (written by the author in the site's repository)";

const PREPARING_SQL = sql.raw(`(${GIT_PREPARING_STATES.map((s) => `'${s}'`).join(", ")})`);

/**
 * SQL condition on `post` (alias given): true unless the post is a Git article still being prepared in the calendar.
 * Posts lists use it, so such a post shows up only once it is ready for review.
 */
export const notPreparingFromGit = (postRef = "post") => sql`not exists (
  select 1 from seo_editorial_calendar gc
  where gc.post_id = ${sql.raw(`${postRef}.id`)} and gc.status <> 'dropped' and gc.brief ->> 'source' = ${GIT_SOURCE} and gc.pipeline_state in ${PREPARING_SQL})`;

/** How many Git articles are being prepared now (the Posts page says so, with a link to the calendar). */
export async function preparingFromGitCount(db?: Db): Promise<number> {
  db ??= await getDb();
  const [r] = rowsOf<{ n: number }>(
    await db.execute(sql`
      select count(*)::int as n from seo_editorial_calendar c join post p on p.id = c.post_id and p.deleted_at is null
      where c.status <> 'dropped' and c.brief ->> 'source' = ${GIT_SOURCE} and c.pipeline_state in ${PREPARING_SQL}`),
  );
  return Number(r?.n ?? 0);
}

export type GitCalendar = { calendarId: string; state: string; draftId: string; imagesRunId: string | null };

type PostLike = { id: string; title: string; collection: string; slug: string; category: string | null; version: number; body: string };

/**
 * A new article from Git: its calendar item (source git, linked to the post), the draft row its images are recorded
 * against, then "Drafted, images pending" and add_images_to_draft_flow. Starting the flow may fail (agent down, the
 * pause): the editorial tick plans the images itself after IMAGES_FLOW_GRACE_MS, so nothing waits for ever.
 */
export async function enterCalendar(post: PostLike, actor: Actor, db?: Db): Promise<GitCalendar> {
  db ??= await getDb();
  const { createItemWithMeta } = await import("../seo-intel/calendar");
  const fingerprint = gitFingerprint(post.collection, post.slug);
  let calendarId = await createItemWithMeta(
    { title: post.title.slice(0, 200), category: post.category ?? undefined },
    { fingerprint, source: GIT_SOURCE, actor: GIT_SOURCE, brief: { collection: post.collection, slug: post.slug, file: `${post.collection}/${post.slug}.mdx` } },
    db,
  );
  if (!calendarId) {
    // The file was pushed before and its post deleted since (or the item dropped): the same item takes the new post.
    const [old] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_editorial_calendar where fingerprint = ${fingerprint}`));
    if (!old) throw new Error(`No calendar item for ${fingerprint}.`);
    calendarId = old.id;
  }
  await db.execute(sql`
    update seo_editorial_calendar set post_id = ${post.id}, owner_id = coalesce(owner_id, ${actor.id}), status = 'in_review', schedule_origin = 'person',
      validation_override_by = ${GIT_SOURCE}, validation_override_at = coalesce(validation_override_at, now()), validation_override_reason = ${GIT_VALIDATION_REASON},
      updated_at = now()
    where id = ${calendarId}`);
  const [d] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot, summary)
      values (${post.id}, ${post.collection}, ${GIT_DRAFT_KIND}, 'git', 'superseded', ${post.version}, ${calendarId}, ${JSON.stringify({ body: post.body })}::jsonb, ${"Pushed from Git: the images of this article are recorded against this row."})
      returning id`),
  );
  const draftId = d!.id;
  const { moveTo } = await import("./pipeline");
  await moveTo(calendarId, "article_drafted", {
    actor: GIT_SOURCE,
    db,
    note: "From Git: images are added where the article has none, then it is checked. It shows in Posts once it is ready for review.",
    detail: { draftId, postId: post.id, file: `${post.collection}/${post.slug}.mdx` },
  });
  return { calendarId, state: "article_drafted", draftId, imagesRunId: await startImages(calendarId, draftId, post.id, actor) };
}

/** add_images_to_draft_flow for a Git article; null when it did not start (the tick plans the images instead). */
async function startImages(calendarId: string, draftId: string, postId: string, actor: Actor): Promise<string | null> {
  try {
    const [{ getEditorialSettings }, { workHalted }, { orchestrator }] = await Promise.all([import("./settings"), import("./policy"), import("../seo-agent/endpoint")]);
    // D-184: paused with "also stop writing and images": the tick plans them after Resume.
    if (workHalted(await getEditorialSettings())) return null;
    if ((await orchestrator()) === "legacy") return null;
    const { kickoff } = await import("../seo-agent/client");
    const r = await kickoff("add_images_to_draft_flow", { calendar_id: calendarId, draft_id: draftId, article_id: postId }, { actor: actor.label, idempotencyKey: `git-images:${draftId}` });
    return r.run_id;
  } catch (err) {
    log.warn("images of a Git article not started; the editorial tick plans them", { operation: "git_import", err });
    return null;
  }
}

/** The Git item of a post, if it has one, with the draft its images are recorded against. */
export async function gitItemOf(postId: string, db?: Db): Promise<{ id: string; state: string; draftId: string | null } | null> {
  db ??= await getDb();
  const [r] = rowsOf<{ id: string; pipeline_state: string; draft_id: string | null }>(
    await db.execute(sql`
      select c.id, c.pipeline_state,
        (select d.id from seo_drafts d where d.calendar_id = c.id and d.kind = ${GIT_DRAFT_KIND} order by d.created_at desc limit 1) as draft_id
      from seo_editorial_calendar c where c.post_id = ${postId} and c.status <> 'dropped' and c.brief ->> 'source' = ${GIT_SOURCE} limit 1`),
  );
  return r ? { id: r.id, state: r.pipeline_state, draftId: r.draft_id } : null;
}

/** States a second push sends back to "Drafted, images pending" (later ones are a person's to handle: scheduled, published). */
const REPUSH_FROM = ["article_drafted", "images_generated", "image_generation_failed", "ready_for_review", "content_validated", "validation_failed"] as const;

/**
 * A Git article pushed again while it is still a draft: the file replaced the body, so the diagrams and illustrations
 * made for it are put back (their rows go back to "generated"; the next settle inserts each one that is not in the body
 * any more, at the end of its section), and the article is checked again from the images step. The cover stays: the
 * push keeps it when the file has none (post-files.ts).
 */
export async function afterGitUpdate(item: { id: string; draftId: string | null }, actor: Actor, db?: Db): Promise<string> {
  db ??= await getDb();
  if (item.draftId) {
    await db.execute(sql`
      update seo_draft_images set status = 'generated', updated_at = now()
      where draft_id = ${item.draftId} and status = 'inserted' and placement = 'inline' and asset_type in ('technical_diagram', 'supporting_illustration')
        and media_id is not null and src is not null`);
  }
  const { moveTo } = await import("./pipeline");
  const moved = await moveTo(item.id, "article_drafted", {
    actor: GIT_SOURCE,
    db,
    from: REPUSH_FROM,
    note: "Pushed again from Git: the images made for it are put back, then it is checked again.",
    detail: { by: actor.label },
  });
  const [r] = rowsOf<{ pipeline_state: string }>(await db.execute(sql`select pipeline_state from seo_editorial_calendar where id = ${item.id}`));
  return moved ? "article_drafted" : (r?.pipeline_state ?? "article_drafted");
}

/** True for a calendar item that came from Git (its brief's source). */
export const isGitItem = (brief: Record<string, unknown> | null | undefined) => (brief ?? {}).source === GIT_SOURCE;
