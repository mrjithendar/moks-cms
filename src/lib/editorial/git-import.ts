import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { labBlockOf, labBlockRaw, type LabBlockRaw } from "./lab-transcript";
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
 * - D-223 (owner, 2026-12-13, replaces "schedule_origin person"): once every mandatory check passes it needs no
 *   approval (the author wrote it); the tick schedules it in the earliest free publishing slot, whatever the policy,
 *   and it publishes at that time. The emergency pause still stops it; a person's Schedule/Unschedule still wins.
 * - images are only added, never replaced; a pushed image the audit fails is a finding for the author;
 * - a second push of the same article updates the same item and puts back the images made for it (`afterGitUpdate`).
 *
 * The images are recorded against a `seo_drafts` row of kind `git_import` (seo_draft_images needs a draft): it is
 * `superseded` from the start, so no review queue, count or digest shows it.
 *
 * The lab check (D-201): the author's marked commands (```bash verify="sandbox"```) run in the lab like a crew draft's
 * (draft_topic_flow, lab_verify.py), as the first step of add_images_to_draft_flow (`gitLabSourceCallback`, then
 * `gitLabReportCallback`). A failed command is an error flag on the `git_import` row, which the content checks count
 * like a crew draft's: the item stops at "Validation failed" until the author fixes it, or a person marks it fixed.
 * The row's `document.lab` says where it is: `pending` (the tick waits for it), `done` or `not_run` (a warning flag).
 */

export const GIT_SOURCE = "git";
export const GIT_DRAFT_KIND = "git_import";

/** The states in which a Git item is still being prepared: its post is not listed in Posts yet. */
export const GIT_PREPARING_STATES = ["article_drafted", "images_generated", "image_generation_failed", "validation_failed"] as const;

/** One calendar item per article file: a second push finds it again. */
export const gitFingerprint = (collection: string, slug: string) => `git:${collection}/${slug}`;

export const GIT_VALIDATION_REASON = "source: git (written by the author in the site's repository)";

/** Where the lab check of a Git article is (`seo_drafts.document.lab`). */
export type GitLab = {
  status: "pending" | "done" | "not_run";
  /** When the check was asked for (the push): the tick waits for a run started since. */
  since: string;
  /** The post version the check runs on: the report's body is saved only if nobody edited the post meanwhile. */
  version: number;
  /** The add_images_to_draft_flow run that took the check (the first to ask). */
  runId?: string | null;
  at?: string;
  note?: string;
  detail?: Record<string, unknown>;
  /** KAN-127: what each marked block printed (lab-transcript.ts), shown on the Review page. */
  transcript?: LabBlockRaw[];
};


const pendingLab = (version: number): GitLab => ({ status: "pending", since: new Date().toISOString(), version });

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
export async function enterCalendar(post: PostLike, actor: Actor, db?: Db, opts: { publishRights?: boolean } = {}): Promise<GitCalendar> {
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
    update seo_editorial_calendar set post_id = ${post.id}, owner_id = coalesce(owner_id, ${actor.id}), status = 'in_review',
      schedule_origin = case when scheduled_by is null then null else schedule_origin end,
      validation_override_by = ${GIT_SOURCE}, validation_override_at = coalesce(validation_override_at, now()), validation_override_reason = ${GIT_VALIDATION_REASON},
      updated_at = now()
    where id = ${calendarId}`);
  await recordPushRights(db, calendarId, opts.publishRights === true, actor);
  const [d] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot, summary, document)
      values (${post.id}, ${post.collection}, ${GIT_DRAFT_KIND}, 'git', 'superseded', ${post.version}, ${calendarId}, ${JSON.stringify({ body: post.body })}::jsonb,
        ${"Pushed from Git: the images and lab check of this article are recorded against this row."}, ${JSON.stringify({ source: GIT_SOURCE, lab: pendingLab(post.version) })}::jsonb)
      returning id`),
  );
  const draftId = d!.id;
  // Owned by the agent's runs (thread_id = id, callbacks.ts ownedDraft): the lab check stores its terminal captures on it.
  await db.execute(sql`update seo_drafts set thread_id = id::text where id = ${draftId}`);
  const { moveTo } = await import("./pipeline");
  await moveTo(calendarId, "article_drafted", {
    actor: GIT_SOURCE,
    db,
    note: "From Git: images are added where the article has none, then it is checked. It shows in Posts once it is ready for review.",
    detail: { draftId, postId: post.id, file: `${post.collection}/${post.slug}.mdx` },
  });
  return { calendarId, state: "article_drafted", draftId, imagesRunId: await startImages(calendarId, draftId, post.id, actor) };
}

/**
 * D-366: why a Git article is in the calendar without its images and checks yet (`brief.git_parked`). `content_sync`:
 * the server made its draft from the site's content at start (bundled-posts.ts); `migration_0108`: it was a draft from
 * the repository before every Git draft got a calendar item; `create_push` (D-369): its file was pushed in "create"
 * mode (PUT by-path with mode=create) while the draft had no calendar item; `unchanged_push` (D-371): its file was
 * pushed unchanged while the draft had no calendar item. Such an item waits at "Planned" (`calendar_created`, no date)
 * with nothing to spend: the tick drafts no item that already has a written post (startDueDrafts), never sends a
 * Git item back to Topics (calendar-leftovers.ts) and moves only drafted items on (advanceReady). It is prepared like a
 * new push (enterCalendar: images, lab check, quality check) the next time its file is pushed with a change, or when a
 * person chooses "Add images and check" (`prepareParkedGitItem`).
 */
export const GIT_PARKED = "git_parked";
export type GitParkedReason = "content_sync" | "migration_0108" | "create_push" | "unchanged_push";
export const GIT_PARKED_NOTE = "From Git, not prepared yet: images and checks start when its file is pushed again with a change, or when you choose Add images and check.";

/** True for a Git item that is waiting with no images or checks yet (it has no `git_import` draft row). */
export const isParkedGitItem = (item: { state: string; draftId: string | null }) => item.draftId === null && (item.state === "calendar_created" || item.state === "topic_selected");

/**
 * A Git article's calendar item with no work started (D-366): source git, linked to the post, the topic counted as
 * validated as for a push, no publish rights (a person approves it, D-354). Returns the item, or null when the file
 * already has an item linked to another post (left as it is).
 */
export async function parkGitItem(post: Pick<PostLike, "id" | "title" | "collection" | "slug" | "category">, actor: Actor, reason: GitParkedReason, db?: Db): Promise<string | null> {
  db ??= await getDb();
  const { createItemWithMeta } = await import("../seo-intel/calendar");
  const fingerprint = gitFingerprint(post.collection, post.slug);
  const id = await createItemWithMeta(
    { title: post.title.slice(0, 200), category: post.category ?? undefined },
    { fingerprint, source: GIT_SOURCE, actor: GIT_SOURCE, brief: { collection: post.collection, slug: post.slug, file: `${post.collection}/${post.slug}.mdx`, [GIT_PARKED]: reason } },
    db,
  );
  if (!id) return null;
  await db.execute(sql`
    update seo_editorial_calendar set post_id = ${post.id}, owner_id = coalesce(owner_id, ${actor.id}), status = 'in_review', pipeline_note = ${GIT_PARKED_NOTE},
      validation_override_by = ${GIT_SOURCE}, validation_override_at = now(), validation_override_reason = ${GIT_VALIDATION_REASON}, updated_at = now()
    where id = ${id}`);
  await recordPushRights(db, id, false, actor);
  return id;
}

/**
 * "Add images and check" on a parked Git item (D-366): the same path as a new push (enterCalendar), without publish
 * rights, so a person approves it. Refused for any other item.
 */
export async function prepareParkedGitItem(calendarId: string, actor: Actor, db?: Db): Promise<GitCalendar> {
  db ??= await getDb();
  const [r] = rowsOf<{ post_id: string | null; state: string; source: string | null; fingerprint: string | null; draft_id: string | null }>(
    await db.execute(sql`
      select c.post_id, c.pipeline_state as state, c.brief ->> 'source' as source, c.fingerprint,
        (select d.id from seo_drafts d where d.calendar_id = c.id and d.kind = ${GIT_DRAFT_KIND} limit 1) as draft_id
      from seo_editorial_calendar c where c.id = ${calendarId} and c.status <> 'dropped'`),
  );
  const { CalendarError } = await import("../seo-intel/calendar");
  if (!r) throw new CalendarError("Calendar item not found.", 404);
  if (r.source !== GIT_SOURCE || !isParkedGitItem({ state: r.state, draftId: r.draft_id })) throw new CalendarError("Only a Git article that is waiting for its images and checks can be prepared here.", 409);
  const [post] = rowsOf<PostLike & { status: string }>(
    await db.execute(sql`select id, title, collection, slug, category, version, body, status from post where id = ${r.post_id} and deleted_at is null`),
  );
  if (!post || !["draft", "review"].includes(post.status)) throw new CalendarError("Its post is not a draft any more.", 409);
  if (r.fingerprint !== gitFingerprint(post.collection, post.slug)) throw new CalendarError("Its post was moved to another address: push the file again.", 409);
  return enterCalendar({ ...post, version: Number(post.version) }, actor, db, { publishRights: false });
}

/**
 * D-373: a published article whose file is in the site's repository is a Git article too, so Source = GitHub lists
 * every article of the repository and not only its drafts. `brief.git_recorded` says how the item came to be:
 * `published_push` when the file was pushed (any mode) while its published post had no calendar item, `retagged` when
 * its published post already had an item from another source (that source is kept in `brief.source_before`).
 * Such an item is history, not work: it is created straight at "Published" with the post's own publication date, no
 * draft row, no flow and no publish rights; the post itself is never changed. Nothing is drafted, imaged, checked or
 * published by it, and it is not written to a connected calendar (calendars/sync.ts): the article was out already.
 * Returns the item's id, or null when the post is not a live published post or the file's Git item belongs to another
 * post.
 */
export const GIT_RECORDED = "git_recorded";
export type GitRecordedHow = "published_push" | "retagged";
export const GIT_RECORDED_NOTE = "From Git: this article was already published when its file was recorded. Nothing was drafted, checked or published for it.";

export async function recordPublishedGitItem(post: Pick<PostLike, "id" | "title" | "collection" | "slug" | "category">, actor: Actor, db?: Db): Promise<string | null> {
  db ??= await getDb();
  const [p] = rowsOf<{ status: string; published_at: string | null }>(
    await db.execute(sql`select status, published_at from post where id = ${post.id} and deleted_at is null`),
  );
  if (!p || p.status !== "published" || !p.published_at) return null;
  const [existing] = rowsOf<{ id: string; source: string | null }>(
    await db.execute(sql`
      select id, brief ->> 'source' as source from seo_editorial_calendar where post_id = ${post.id} and status <> 'dropped'
      order by (brief ->> 'source' = ${GIT_SOURCE}) desc nulls last, created_at limit 1`),
  );
  if (existing) {
    if (existing.source === GIT_SOURCE) return existing.id;
    // The file is in the repository, so the owner counts the article as theirs from Git (2026-12-16). The item keeps
    // everything else, and the source it had is kept so it can be put back.
    await db.execute(sql`
      update seo_editorial_calendar set updated_at = now(),
        brief = coalesce(brief, '{}'::jsonb) || jsonb_build_object('source', ${GIT_SOURCE}::text, ${GIT_RECORDED}::text, 'retagged'::text,
          'source_before', coalesce(brief ->> 'source', case when kind = 'measured' then 'measured' else 'editorial' end))
      where id = ${existing.id} and coalesce(brief ->> 'source', '') <> ${GIT_SOURCE}`);
    await db.execute(sql`
      insert into seo_calendar_events (calendar_id, state, note, actor, detail)
      values (${existing.id}, 'published', ${"Recorded as a Git article: its file is in the site's repository."}, ${GIT_SOURCE}, ${JSON.stringify({ sourceBefore: existing.source, by: actor.label.slice(0, 200) })}::jsonb)`);
    return existing.id;
  }
  const { createItemWithMeta } = await import("../seo-intel/calendar");
  const file = `${post.collection}/${post.slug}.mdx`;
  const id = await createItemWithMeta(
    { title: post.title.slice(0, 200), category: post.category ?? undefined },
    { fingerprint: gitFingerprint(post.collection, post.slug), source: GIT_SOURCE, actor: GIT_SOURCE, brief: { collection: post.collection, slug: post.slug, file, [GIT_RECORDED]: "published_push" } },
    db,
  );
  if (!id) return null;
  await db.execute(sql`
    update seo_editorial_calendar c set post_id = ${post.id}, owner_id = coalesce(c.owner_id, p.author_id, ${actor.id}), status = 'published',
      published_at = p.published_at, pipeline_state = 'published', pipeline_note = ${GIT_RECORDED_NOTE}, pipeline_at = p.published_at,
      validation_override_by = ${GIT_SOURCE}, validation_override_at = now(), validation_override_reason = ${GIT_VALIDATION_REASON}, updated_at = now()
    from post p where p.id = ${post.id} and c.id = ${id}`);
  await recordPushRights(db, id, false, actor);
  // D-437: the item and its "published" event carry the post's own publication time, not the time it was recorded,
  // so "Articles published" in the editorial overview and the Pipeline's recently published rows count real
  // publications only.
  await db.execute(sql`
    insert into seo_calendar_events (calendar_id, state, note, actor, detail, at)
    select ${id}, 'published', ${GIT_RECORDED_NOTE}, ${GIT_SOURCE}, ${JSON.stringify({ postId: post.id, file })}::jsonb, p.published_at
    from post p where p.id = ${post.id}`);
  return id;
}

/** add_images_to_draft_flow for a Git article; null when it did not start (the tick plans the images instead). */
async function startImages(calendarId: string, draftId: string, postId: string, actor: Actor, key = `git-images:${draftId}`): Promise<string | null> {
  try {
    const [{ getEditorialSettings }, { workHalted }, { orchestrator }] = await Promise.all([import("./settings"), import("./policy"), import("../seo-agent/endpoint")]);
    // D-184: paused with "also stop writing and images": the tick plans them after Resume.
    if (workHalted(await getEditorialSettings())) return null;
    if ((await orchestrator()) === "legacy") return null;
    const { kickoff } = await import("../seo-agent/client");
    const r = await kickoff("add_images_to_draft_flow", { calendar_id: calendarId, draft_id: draftId, article_id: postId }, { actor: actor.label, idempotencyKey: key });
    return r.run_id;
  } catch (err) {
    log.warn("images of a Git article not started; the editorial tick plans them", { operation: "git_import", err });
    return null;
  }
}

/**
 * G-SEC-1 (D-354): whether the latest push of the article came from someone with publish rights (an admin's posts:write
 * key, post-files.ts). Only then does the push stand in for a person's approval (D-223, governance.ts gitSelfApproved);
 * a posts:draft key's push waits for an approval like any other draft. Each push sets it again: a later push with a
 * draft-only key takes the exemption away.
 */
async function recordPushRights(db: Db, calendarId: string, rights: boolean, actor: Actor): Promise<void> {
  const { GIT_PUBLISH_RIGHTS } = await import("./governance");
  await db.execute(sql`
    update seo_editorial_calendar set brief = coalesce(brief, '{}'::jsonb) || ${JSON.stringify({ [GIT_PUBLISH_RIGHTS]: rights, git_pushed_by: actor.label.slice(0, 200) })}::jsonb, updated_at = now()
    where id = ${calendarId}`);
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
 * push keeps it when the file has none (post-files.ts). Its marked commands run in the lab again (D-201): the flags
 * of the last check go, and add_images_to_draft_flow starts again for the new version (its images are kept).
 */
export async function afterGitUpdate(item: { id: string; draftId: string | null }, actor: Actor, db?: Db, opts: { publishRights?: boolean } = {}): Promise<string> {
  db ??= await getDb();
  await recordPushRights(db, item.id, opts.publishRights === true, actor);
  const draftId = item.draftId;
  let post: { id: string; version: number } | undefined;
  if (draftId) {
    await db.execute(sql`
      update seo_draft_images set status = 'generated', updated_at = now()
      where draft_id = ${draftId} and status = 'inserted' and placement = 'inline' and asset_type in ('technical_diagram', 'supporting_illustration')
        and media_id is not null and src is not null`);
    // D-228: the generated cover goes back too when the file named another one (settle sets it again).
    await db.execute(sql`
      update seo_draft_images i set status = 'generated', updated_at = now()
      from post p where i.draft_id = ${draftId} and i.asset_type = 'featured_image' and i.status = 'inserted' and i.media_id is not null and i.src is not null
        and p.id = i.post_id and coalesce(p.featured_image ->> 'src', '') <> i.src`);
    [post] = rowsOf<{ id: string; version: number }>(await db.execute(sql`select p.id, p.version from seo_drafts d join post p on p.id = d.article_id where d.id = ${draftId}`));
    if (post) {
      await db.execute(sql`
        update seo_drafts set thread_id = id::text, updated_at = now(),
          document = jsonb_set(coalesce(document, '{}'::jsonb), '{lab}', ${JSON.stringify(pendingLab(Number(post.version)))}::jsonb, true),
          flags = coalesce((select jsonb_agg(f) from jsonb_array_elements(flags) f where f->>'source' is distinct from 'lab'), '[]'::jsonb)
        where id = ${draftId}`);
    }
  }
  const { moveTo } = await import("./pipeline");
  const moved = await moveTo(item.id, "article_drafted", {
    actor: GIT_SOURCE,
    db,
    from: REPUSH_FROM,
    note: "Pushed again from Git: the images made for it are put back, then it is checked again.",
    detail: { by: actor.label },
  });
  if (moved && draftId && post) await startImages(item.id, draftId, post.id, actor, `git-images:${draftId}:v${post.version}`);
  const [r] = rowsOf<{ pipeline_state: string }>(await db.execute(sql`select pipeline_state from seo_editorial_calendar where id = ${item.id}`));
  return moved ? "article_drafted" : (r?.pipeline_state ?? "article_drafted");
}

/** True for a calendar item that came from Git (its brief's source). */
export const isGitItem = (brief: Record<string, unknown> | null | undefined) => (brief ?? {}).source === GIT_SOURCE;

/** A callback error for the agent; loaded on use (posts.ts imports this module, and the callbacks import posts.ts). */
async function fail(message: string, status: number, code: string): Promise<never> {
  const { CallbackError } = await import("../seo-agent/callbacks");
  throw new CallbackError(message, status, code);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type LabRow = { id: string; kind: string; document: unknown; post_id: string; body: string; version: number; status: string };

const docOf = (raw: unknown): Record<string, unknown> => {
  const v = typeof raw === "string" ? JSON.parse(raw) : raw;
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
};
const labOf = (raw: unknown): GitLab | null => {
  const lab = docOf(raw).lab;
  return lab && typeof lab === "object" ? (lab as GitLab) : null;
};

async function labRow(db: Db, calendarId: string, draftId: string): Promise<LabRow | null> {
  const [r] = rowsOf<LabRow>(
    await db.execute(sql`
      select d.id, d.kind, d.document, p.id as post_id, p.body, p.version, p.status from seo_drafts d
      join seo_editorial_calendar c on c.id = d.calendar_id join post p on p.id = c.post_id and p.deleted_at is null
      where d.id = ${draftId} and d.calendar_id = ${calendarId}`),
  );
  return r ?? null;
}

async function setLab(db: Db, draftId: string, lab: GitLab, flags?: Record<string, unknown>[]) {
  await db.execute(sql`
    update seo_drafts set updated_at = now(), document = jsonb_set(coalesce(document, '{}'::jsonb), '{lab}', ${JSON.stringify(lab)}::jsonb, true)
    ${flags ? sql`, flags = coalesce((select jsonb_agg(f) from jsonb_array_elements(flags) f where f->>'source' is distinct from 'lab'), '[]'::jsonb) || ${JSON.stringify(flags)}::jsonb` : sql``}
    where id = ${draftId}`);
}

const sourceSchema = z.object({ draftId: z.string().regex(UUID), runId: z.string().max(80).nullable().default(null) });

/**
 * POST /editorial/calendar/{id}/git-lab/source — add_images_to_draft_flow's first step asks whether the draft is a
 * Git article whose lab check is still to run, and gets the post's body. Anything else: `{lab: false}`, and the flow
 * goes straight to the images. The first run to ask takes the check; another run (a retry from before a re-push) does not.
 */
export async function gitLabSourceCallback(calendarId: string, body: unknown) {
  if (!UUID.test(calendarId)) return fail("Invalid calendar id.", 400, "invalid");
  const p = sourceSchema.safeParse(body ?? {});
  if (!p.success) return fail("Invalid request: draftId is required.", 400, "invalid");
  const db = await getDb();
  const r = await labRow(db, calendarId, p.data.draftId);
  const lab = r?.kind === GIT_DRAFT_KIND ? labOf(r.document) : null;
  if (!r || lab?.status !== "pending") return { lab: false };
  if (lab.runId && lab.runId !== p.data.runId) return { lab: false };
  if (!lab.runId) await setLab(db, r.id, { ...lab, runId: p.data.runId });
  return { lab: true, body: r.body, version: Number(r.version) };
}

const reportSchema = z.object({
  draftId: z.string().regex(UUID),
  runId: z.string().max(80).nullable().default(null),
  body: z.string().max(400_000),
  flags: z.array(z.object({ claim: z.string().max(2000).default(""), reason: z.string().max(4000).default(""), severity: z.string().max(20).default("warning") })).max(200).default([]),
  detail: z.record(z.string(), z.unknown()).default({}),
  // KAN-127: one entry per marked block; checked and capped to the lab's own output limits before it is stored.
  transcript: z.array(z.unknown()).max(200).default([]),
  // D-291: the lab's recordings of the commands (D-202 evidence entries), kept so the weekly re-verification can run the
  // ones that passed again once the article is live.
  evidence: z.array(z.record(z.string(), z.unknown())).max(50).default([]),
  // D-349 (Phase 10): one verification record per marked block (seo-agent execution/verification_record.py), read by the
  // article's "How we tested this" section (verification-summary.ts).
  records: z.array(z.record(z.string(), z.unknown())).max(50).default([]),
});

/**
 * POST /editorial/calendar/{id}/git-lab/report — the lab check's results. Its flags replace the last check's on the
 * `git_import` row (`source: "lab"`; an error stops the item at validation, D-201). The body comes back without the
 * lab's fence attributes and with any terminal capture: it is saved when nobody edited the post since the check began
 * (`bodyUpdated: false` otherwise). A report from a run that did not take the check is ignored.
 */
export async function gitLabReportCallback(calendarId: string, body: unknown) {
  if (!UUID.test(calendarId)) return fail("Invalid calendar id.", 400, "invalid");
  const p = reportSchema.safeParse(body ?? {});
  if (!p.success) return fail(`Invalid request: ${p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = p.data;
  const db = await getDb();
  const r = await labRow(db, calendarId, b.draftId);
  if (!r || r.kind !== GIT_DRAFT_KIND) return fail("No Git article with this draft in this calendar item.", 404, "not_found");
  const lab = labOf(r.document);
  if (lab?.status !== "pending" || (lab.runId && lab.runId !== b.runId)) return { ok: true, ignored: true, bodyUpdated: false, flags: 0 };
  const flags = b.flags.map((f) => ({
    code: "needs_fact_check",
    severity: f.severity === "error" ? "error" : "warning",
    message: `${f.claim.slice(0, 160)}: ${f.reason.slice(0, 500)}`,
    source: "lab",
  }));
  const transcript = b.transcript.map(labBlockOf).filter((x) => x !== null).map(labBlockRaw);
  await setLab(db, r.id, { ...lab, status: "done", runId: b.runId, at: new Date().toISOString(), detail: b.detail, transcript }, flags);
  if (b.evidence.length) {
    await db.execute(sql`update seo_drafts set document = jsonb_set(coalesce(document, '{}'::jsonb), '{lab_evidence}', ${JSON.stringify(b.evidence)}::jsonb, true) where id = ${r.id}`);
  }
  if (b.records.length) {
    // KAN-182: a pass is stored only with the lab manager's attestation for this post and draft; anything else keeps
    // its evidence but is stored as "Not verified by the Lab" (needs a person to check).
    const [{ importedRecords, labAttestationKey }, { agentToken }, { recordLabAttestationFailure }] = await Promise.all([
      import("./verification-summary"),
      import("../seo-agent/config"),
      import("../metrics"),
    ]);
    const safe = importedRecords(b.records, labAttestationKey(agentToken()), { articleId: r.post_id, revisionIds: new Set([r.id]) });
    for (const reason of safe.stripped) recordLabAttestationFailure(reason, "import");
    if (safe.stripped.length) log.warn("Git article lab records without a valid attestation were stored as not verified", { operation: "git_import", calendarId, draftId: r.id, stripped: safe.stripped.length, reasons: [...new Set(safe.stripped)] });
    await db.execute(sql`update seo_drafts set document = jsonb_set(coalesce(document, '{}'::jsonb), '{verification_records}', ${JSON.stringify(safe.records)}::jsonb, true) where id = ${r.id}`);
  }
  let bodyUpdated = false;
  if (b.body.trim() && b.body !== r.body && ["draft", "review"].includes(r.status)) {
    const [{ updatePost, ConflictError }, { automationActor }] = await Promise.all([import("../posts"), import("./pipeline")]);
    try {
      await updatePost({ ...(await automationActor(db)), label: "seo-agent (lab check)" }, r.post_id, { body: b.body }, { baseVersion: lab.version, reason: "lab", incompleteDrafts: true, notifySearchEngines: false });
      bodyUpdated = true;
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
    }
  }
  const errors = flags.filter((f) => f.severity === "error").length;
  log.info("lab check of a Git article reported", { operation: "git_import", calendarId, draftId: r.id, errors, flags: flags.length, bodyUpdated });
  return { ok: true, bodyUpdated, flags: flags.length, errors };
}

/**
 * The editorial tick, before it places a Git article's images (pipeline.ts checkDraftImages): a note to wait while
 * its lab check is pending and an add_images_to_draft_flow run started since the push is still running (or, with
 * none yet, for `graceMs`), or null to go on. A run that ended without a report, or none within `graceMs`, leaves the
 * commands unchecked: `not_run`, with a warning flag a person sees in review, and the item goes on.
 */
export async function gitLabWait(db: Db, draftId: string, graceMs: number): Promise<string | null> {
  const [d] = rowsOf<{ kind: string; document: unknown }>(await db.execute(sql`select kind, document from seo_drafts where id = ${draftId}`));
  const lab = d?.kind === GIT_DRAFT_KIND ? labOf(d.document) : null;
  if (!lab || lab.status !== "pending") return null;
  const [run] = rowsOf<{ status: string }>(
    await db.execute(sql`
      select status from seo_flow_runs where flow_name = 'add_images_to_draft_flow' and (draft_id = ${draftId}::uuid or inputs->>'draft_id' = ${draftId})
        and started_at >= ${lab.since}::timestamptz - interval '5 seconds'
      order by started_at desc limit 1`),
  );
  const waiting = run ? ["queued", "running", "retrying"].includes(run.status) : Date.now() - Date.parse(lab.since) < graceMs;
  if (waiting) return "Waiting for the lab check of the article's marked commands.";
  const note = run
    ? `add_images_to_draft_flow ended (${run.status}) without running the lab check`
    : "add_images_to_draft_flow did not start, so the lab check did not run";
  await setLab(db, draftId, { ...lab, status: "not_run", at: new Date().toISOString(), note }, [
    { code: "lab_not_run", severity: "warning", message: `The marked commands were not run in the lab: ${note}. Push the article again to retry.`, source: "lab" },
  ]);
  return null;
}
