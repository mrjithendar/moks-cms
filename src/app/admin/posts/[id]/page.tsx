import { eq } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import { notFound } from "next/navigation";
import { getDb, schema } from "@/db";
import { actorOf } from "@/lib/admin";
import { getCategories } from "@/lib/categories";
import { outputBlocksForPost } from "@/lib/editorial/output-actions";
import { qualitySummaryForPost } from "@/lib/editorial/quality/report";
import { maintenanceForPost } from "@/lib/editorial/maintenance";
import { reverifyForPost } from "@/lib/editorial/reverify";
import { generationOptions } from "@/lib/media-gen/options";
import { rowToForm } from "@/lib/post-form";
import { getPostRow, PostError } from "@/lib/posts";
import { getAutosave } from "@/lib/revisions";
import { crewNotesForPost, handOffForPost } from "@/lib/seo-intel/handoff";
import { requireRole } from "@/lib/session";
import { PostEditor } from "../PostEditor";
import { CrewNotes } from "./CrewNotes";
import { MaintenancePanel } from "./MaintenancePanel";
import { OutputBlocks } from "./OutputBlocks";
import { QualitySummary } from "./QualitySummary";
import { ReverifyPanel } from "./ReverifyPanel";

export const metadata = { title: "Edit post" };

export default async function EditPostPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole("admin", "author");
  const actor = actorOf(user);
  const { id } = await params;
  // A finished editorial-calendar draft moves into this post before it is loaded (idempotent; never overwrites edits).
  await handOffForPost(id);
  const row = await getPostRow(actor, id).catch((e) => {
    if (e instanceof PostError) notFound();
    throw e;
  });
  if (row.deletedAt) notFound();
  const db = await getDb();
  const [categories, imageGeneration, autosave, [author], notes, outputs, reverify, quality, maintenance] = await Promise.all([
    getCategories(),
    generationOptions(),
    getAutosave(actor, "post", id),
    db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, row.authorId)),
    row.status === "published" ? null : crewNotesForPost(id),
    // D-206: command output blocks of an AI draft and their lab recordings; acting on them is for admins.
    row.status === "published" || user.role !== "admin" ? null : outputBlocksForPost(actor, id),
    // D-291: a live post's weekly lab re-verification and its Re-verify button; admins only.
    row.status === "published" && user.role === "admin" ? reverifyForPost(id) : null,
    // Phase 11 (D-355): the latest quality check, its critical failures and blocking claims; not for live posts.
    row.status === "published" ? null : qualitySummaryForPost(id).catch(() => null),
    // D-353: a live article's content maintenance (dependencies, signals, tested corrections); admins only.
    row.status === "published" && user.role === "admin" ? maintenanceForPost(id) : null,
  ]);
  const showMaintenance = row.status === "published" && user.role === "admin";
  return (
    <>
      {user.role === "admin" && (
        <p className="mb-3 text-right text-sm">
          <Link className="underline" href={`/admin/posts/${row.id}/insights`}>Search insights and AI proposals</Link>
        </p>
      )}
      <PostEditor
        notes={
          (notes && (notes.incomplete || notes.flags.length > 0)) || reverify || outputs || quality || showMaintenance ? (
            <>
              {quality && <QualitySummary summary={quality} />}
              {notes && (notes.incomplete || notes.flags.length > 0) && <CrewNotes postId={row.id} notes={notes} canResolve={user.role === "admin"} />}
              {showMaintenance && <MaintenancePanel postId={row.id} view={maintenance} />}
              {reverify && <ReverifyPanel postId={row.id} status={reverify} />}
              {outputs && <OutputBlocks postId={row.id} version={row.version} blocks={outputs} />}
            </>
          ) : undefined
        }
        id={row.id}
        initial={rowToForm(row)}
        version={row.version}
        autosaved={autosave ? { value: rowToForm(autosave.payload), savedAt: autosave.savedAt.toISOString(), baseVersion: autosave.baseVersion } : null}
        userId={user.id}
        authorName={author?.name ?? "Unknown"}
        categories={categories}
        canPin={user.role === "admin"}
          imageGeneration={imageGeneration}
      />
    </>
  );
}
