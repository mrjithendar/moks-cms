"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { editorActor, run, staffActor, type ActionResult } from "@/lib/admin";
import { bulkSummary } from "@/lib/bulk-summary";
import { log } from "@/lib/log";
import { rowToForm, type PostFormValue } from "@/lib/post-form";
import {
  ConflictError,
  createPost,
  createPublishedPost,
  deletePostPermanently,
  DuplicatePostError,
  duplicatePost,
  getPostRow,
  PostError,
  publishPost,
  restorePost,
  trashPost,
  updatePost,
  type Actor,
  type PostRow,
} from "@/lib/posts";
import { clearAutosave, getRevision, listRevisions, saveAutosave } from "@/lib/revisions";

export type SaveIntent = "save" | "publish" | "unpublish";
export type SaveResult =
  | { ok: true; id: string; version: number; status: string; savedAt: string; publishedAt: string | null; message: string; warnings?: string[] }
  | { ok: false; error: string; issues?: string[]; conflict?: { version: number; savedAt: string }; duplicate?: { canOverride: boolean } };

const ok = (row: PostRow & { warnings?: string[] }, message: string): SaveResult => ({
  ok: true,
  id: row.id,
  version: row.version,
  status: row.status,
  savedAt: row.savedAt.toISOString(),
  publishedAt: row.publishedAt?.toISOString() ?? null,
  message: row.warnings?.length ? `${message} ${row.warnings.length} thing(s) to fix before publishing.` : message,
  ...(row.warnings?.length ? { warnings: row.warnings } : {}),
});

/**
 * `actor`: who saved, when known. A duplicate (lib/post-duplicates.ts) tells an admin's editor to offer "Publish this
 * copy anyway".
 */
function failure(error: unknown, actor?: Actor | null): SaveResult {
  if (error instanceof ConflictError) return { ok: false, error: error.message, conflict: error.current };
  if (error instanceof DuplicatePostError) return { ok: false, error: error.message, issues: error.issues, duplicate: { canOverride: actor?.role === "admin" } };
  if (error instanceof PostError) return { ok: false, error: error.message, issues: error.issues };
  throw error;
}

/**
 * The editor's Save draft / Update of an existing post: a scheduled or published post keeps its status (Update), a
 * draft stays a draft and may be incomplete. Fields left out of `patch` keep their stored values. The bulk SEO view
 * (bulkSeoAction) saves through here too, so both get the same permission, validation and version checks and record a
 * revision the same way.
 */
function saveExisting(actor: Actor, id: string, patch: Partial<PostFormValue>, baseVersion?: number, allowDuplicate?: boolean) {
  return updatePost(actor, id, patch, { baseVersion, incompleteDrafts: true, allowDuplicate });
}

const savedMessage = (row: PostRow) => (row.status === "published" ? "Updated." : row.status === "scheduled" ? "Saved. Still scheduled." : "Draft saved.");

/**
 * Commit the editor's value. "save" keeps the status (Save draft / Update), "publish" publishes now or
 * schedules (future date), "unpublish" returns it to draft. `baseVersion` guards against overwriting a
 * newer save from another tab or editor; pass the latest version to overwrite deliberately. `allowDuplicate`: the
 * admin pressed "Publish this copy anyway" after the duplicate check refused the save (only an admin's counts;
 * audited).
 */
export async function savePostAction(id: string | null, data: PostFormValue, intent: SaveIntent, baseVersion?: number, opts: { allowDuplicate?: boolean } = {}): Promise<SaveResult> {
  let actor: Actor | null = null;
  try {
    actor = await editorActor();
    const allowDuplicate = opts.allowDuplicate === true;
    if (!id) {
      if (intent === "publish") {
        // One write. A draft saved first stayed behind when the post was not ready to publish: the editor had no
        // id for it, so the next Publish tried to create it again and failed on its slug.
        const row = await createPublishedPost(actor, { ...data }, undefined, { allowDuplicate });
        return ok(row, row.status === "scheduled" ? "Scheduled." : "Published.");
      }
      const created = await createPost(actor, { ...data, status: data.status === "published" || data.status === "scheduled" ? "draft" : data.status }, { incompleteDrafts: true });
      return ok(created, "Draft saved.");
    }
    if (intent === "publish") {
      const row = await publishPost(actor, id, { ...data }, { baseVersion, allowDuplicate });
      // D-192: a calendar post waiting only for images, checks or its draft is saved and queued, not refused.
      if (row.queued) return ok(row, `Saved. ${row.queued.message} Your request is recorded; nothing more to do.`);
      return ok(row, row.status === "scheduled" ? "Scheduled." : "Published.");
    }
    if (intent === "unpublish") {
      const row = await updatePost(actor, id, { ...data, status: "draft" }, { baseVersion, reason: "unpublish", incompleteDrafts: true });
      return ok(row, "Switched to draft. It is no longer public.");
    }
    const row = await saveExisting(actor, id, data, baseVersion, allowDuplicate);
    return ok(row, savedMessage(row));
  } catch (error) {
    return failure(error, actor);
  } finally {
    revalidatePath("/admin/posts");
  }
}

/** Debounced autosave: the user's working copy, never visible to readers until committed. */
export async function autosavePostAction(id: string, baseVersion: number, data: PostFormValue): Promise<{ ok: true; savedAt: string } | { ok: false; error: string }> {
  try {
    const actor = await editorActor();
    await getPostRow(actor, id);
    const at = await saveAutosave(actor, "post", id, baseVersion, data);
    return { ok: true, savedAt: at.toISOString() };
  } catch (error) {
    return { ok: false, error: error instanceof PostError ? error.message : "Autosave failed." };
  }
}

export async function discardAutosaveAction(id: string): Promise<void> {
  const actor = await staffActor();
  await clearAutosave(actor, "post", id);
}

/** Latest committed version (after a conflict). */
export async function loadLatestPostAction(id: string): Promise<{ value: PostFormValue; version: number }> {
  const actor = await staffActor();
  const row = await getPostRow(actor, id);
  return { value: rowToForm(row), version: row.version };
}

export async function listPostRevisionsAction(id: string) {
  const actor = await staffActor();
  await getPostRow(actor, id);
  return (await listRevisions("post", id)).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/** Load a revision into the editor (not saved until the author saves, which adds a new revision). */
export async function loadPostRevisionAction(id: string, revisionId: string): Promise<PostFormValue> {
  const actor = await staffActor();
  await getPostRow(actor, id);
  const rev = await getRevision("post", id, revisionId);
  return rowToForm(rev.payload);
}

/** Live check for the permalink field. */
export async function checkSlugAction(collection: string, slug: string, id: string | null): Promise<{ available: boolean }> {
  await staffActor();
  const db = await getDb();
  const [clash] = await db
    .select({ id: schema.post.id })
    .from(schema.post)
    .where(and(eq(schema.post.collection, collection), eq(schema.post.slug, slug), id ? ne(schema.post.id, id) : undefined));
  return { available: !clash };
}

export async function trashPostAction(id: string): Promise<ActionResult> {
  const actor = await staffActor();
  const result = await run(() => trashPost(actor, id), () => ({ ok: true, message: "Moved to the trash." }));
  revalidatePath("/admin/posts");
  return result;
}

/** Backwards-compatible name used by older callers. */
export async function removePost(id: string): Promise<ActionResult> {
  return trashPostAction(id);
}

export async function duplicatePostAction(id: string): Promise<ActionResult> {
  const actor = await staffActor();
  const result = await run(() => duplicatePost(actor, id), (row) => ({ ok: true, id: row.id, message: "Duplicated as a new draft." }));
  revalidatePath("/admin/posts");
  return result;
}

/** Bulk actions; each post goes through the same permission and validation checks. */
export async function bulkPosts(ids: string[], action: "publish" | "draft" | "archive" | "trash" | "restore" | "delete"): Promise<ActionResult> {
  const actor = await staffActor();
  const failures: string[] = [];
  const queued: string[] = [];
  const db = await getDb();
  const rows = await db.select({ id: schema.post.id, title: schema.post.title }).from(schema.post).where(inArray(schema.post.id, ids.slice(0, 200)));
  for (const row of rows) {
    let waiting: string | null = null;
    const result = await run(async () => {
      if (action === "trash") return trashPost(actor, row.id);
      if (action === "restore") return restorePost(actor, row.id);
      if (action === "delete") return deletePostPermanently(actor, row.id);
      if (action === "publish") {
        const saved = await publishPost(actor, row.id, {});
        waiting = saved.queued?.message ?? null;
        return;
      }
      await updatePost(actor, row.id, { status: action === "archive" ? "archived" : "draft" });
    });
    if (!result.ok) failures.push(`${row.title}: ${result.issues?.[0] ?? result.error}`);
    else if (waiting) queued.push(`${row.title}: ${waiting}`);
  }
  revalidatePath("/admin/posts");
  return bulkSummary(rows.length, queued, failures);
}

/** One changed row of the bulk SEO view (admin/posts/seo): the version it was loaded at and its three search fields. */
export type SeoEdit = { id: string; version: number; seoTitle: string | null; seoDescription: string | null; noindex: boolean };
export type SeoRowResult =
  | { id: string; ok: true; version: number; savedAt: string; message: string; warnings?: string[]; seoTitle: string | null; seoDescription: string | null; noindex: boolean }
  | { id: string; ok: false; error: string; issues?: string[]; conflict?: { version: number; savedAt: string } };

const seoEdits = z
  .array(z.object({ id: z.string(), version: z.number().int().min(1), seoTitle: z.string().nullable(), seoDescription: z.string().nullable(), noindex: z.boolean() }))
  .max(200, "Save at most 200 posts at a time.");

/**
 * Save the bulk SEO view's changed rows. Each row is saved on its own, exactly like the editor's Save / Update
 * (saveExisting): permission (authors only their own posts), the same validation, the version the row was loaded at,
 * and a revision. A row that fails (a newer save elsewhere, an invalid value, a post this account may not edit) is
 * reported with its reason and the other rows are still saved.
 */
export async function bulkSeoAction(rows: SeoEdit[]): Promise<{ ok: true; rows: SeoRowResult[] } | { ok: false; error: string }> {
  let actor: Actor;
  try {
    actor = await editorActor();
  } catch (error) {
    if (error instanceof PostError) return { ok: false, error: error.message };
    throw error;
  }
  const parsed = seoEdits.safeParse(rows);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "The changes could not be read." };
  const results: SeoRowResult[] = [];
  try {
    for (const edit of parsed.data) {
      try {
        const row = await saveExisting(actor, edit.id, { seoTitle: edit.seoTitle, seoDescription: edit.seoDescription, noindex: edit.noindex }, edit.version);
        const saved = ok(row, savedMessage(row));
        if (saved.ok) results.push({ ...saved, id: edit.id, seoTitle: row.seoTitle, seoDescription: row.seoDescription, noindex: row.noindex });
      } catch (error) {
        if (error instanceof PostError) {
          const failed = failure(error);
          if (!failed.ok) results.push({ ...failed, id: edit.id });
        } else {
          log.error("bulk SEO save failed", { err: error, postId: edit.id });
          results.push({ id: edit.id, ok: false, error: "Something went wrong. The error has been logged." });
        }
      }
    }
  } finally {
    revalidatePath("/admin/posts");
  }
  return { ok: true, rows: results };
}

/** Preview a post's committed version from the list (staff-only token, noindex, not cached). */
export async function previewPostAction(id: string): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  const actor = await staffActor();
  try {
    const { createPreview } = await import("@/lib/preview");
    return { ok: true, token: await createPreview(actor, "post", rowToForm(await getPostRow(actor, id))) };
  } catch (error) {
    return { ok: false, error: error instanceof PostError ? error.message : "Preview is unavailable." };
  }
}
