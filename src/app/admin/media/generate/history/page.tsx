import { and, desc, eq, isNull } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import { AdminHeader } from "@/components/admin/ui";
import { PagePicker } from "@/components/admin/PagePicker";
import { getDb, schema } from "@/db";
import { MEDIA_HISTORY_VIEWS, MEDIA_PICKER, mediaKindOf, viewTitle } from "@/lib/admin-views";
import { requireRole } from "@/lib/session";
import { History } from "./History";

export const metadata = { title: "History" };

/**
 * Media → Generation history (D-319; Generate's History tab before, whose `?tab=history` address redirects here): every
 * image and video job, yours (an admin sees everyone's), with its prompt, crew run, state, time and results. A job
 * opens on Generate.
 */
export default async function GenerationHistoryPage({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  // Images or videos only: chosen in the page's Show select (D-342; menu sub-entries D-322 to Phase 03); without `kind`, both.
  const kind = mediaKindOf((await searchParams).kind);
  const user = await requireRole("admin", "author");
  const db = await getDb();
  const posts = await db
    .select({ id: schema.post.id, title: schema.post.title })
    .from(schema.post)
    .where(and(isNull(schema.post.deletedAt), user.role === "admin" ? undefined : eq(schema.post.authorId, user.id)))
    .orderBy(desc(schema.post.savedAt))
    .limit(100);

  return (
    <>
      <AdminHeader
        title={kind ? `History · ${viewTitle(MEDIA_HISTORY_VIEWS, kind)}` : "History"}
        breadcrumbs={[{ href: "/admin/media", label: "Media" }]}
        description={
          <>
            Every {kind === "image" ? "image" : kind === "video" ? "video" : "image and video"} made with <Link href="/admin/media/generate" className="link">Generate</Link>, in the post editor or by the editorial workflow{user.role === "admin" ? ", by everyone" : ""}, newest first. Open one to download its results, set one as a featured image, generate again or reuse the request.
          </>
        }
      />
      <PagePicker label="Show" options={MEDIA_PICKER} current={kind ? `history-${kind}` : "history"} />
      <History key={kind} posts={posts} kind={kind} />
    </>
  );
}
