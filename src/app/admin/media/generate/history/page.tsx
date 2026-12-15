import { and, desc, eq, isNull } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import { AdminHeader } from "@/components/admin/ui";
import { getDb, schema } from "@/db";
import { requireRole } from "@/lib/session";
import { History } from "./History";

export const metadata = { title: "Media generation history" };

/**
 * Media → Generation history (D-319; Generate's History tab before, whose `?tab=history` address redirects here): every
 * image and video job, yours (an admin sees everyone's), with its prompt, crew run, state, time and results. A job
 * opens on Generate.
 */
export default async function GenerationHistoryPage() {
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
        title="Generation history"
        breadcrumbs={[{ href: "/admin/media", label: "Media" }]}
        description={
          <>
            Every image and video made with <Link href="/admin/media/generate" className="link">Generate</Link>, in the post editor or by the editorial workflow{user.role === "admin" ? ", by everyone" : ""}, newest first. Open one to download its results, set one as a featured image, generate again or reuse the request.
          </>
        }
      />
      <History posts={posts} />
    </>
  );
}
