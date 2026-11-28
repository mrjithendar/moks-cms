import { and, desc, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import { AdminHeader } from "@/components/admin/ui";
import { Alert } from "@/components/ui/form";
import { getDb, schema } from "@/db";
import { actorOf } from "@/lib/admin";
import { jobDetail, type JobView } from "@/lib/media-gen/jobs";
import { requireRole } from "@/lib/session";
import { settingsHref } from "@/lib/settings-areas";
import { Workspace } from "./Workspace";

export const metadata = { title: "Generate media" };

/**
 * Media → Generate (D-112): images and video made in the background through LiteLLM, by the Visual crew. The history
 * lists every job with its prompt, crew run, state, time and results.
 */
export default async function GenerateMediaPage({ searchParams }: { searchParams: Promise<{ job?: string; reuse?: string; postId?: string; tab?: string }> }) {
  const user = await requireRole("admin", "author");
  const sp = await searchParams;
  const actor = actorOf(user);
  const db = await getDb();
  const posts = await db
    .select({ id: schema.post.id, title: schema.post.title })
    .from(schema.post)
    .where(and(isNull(schema.post.deletedAt), user.role === "admin" ? undefined : eq(schema.post.authorId, user.id)))
    .orderBy(desc(schema.post.savedAt))
    .limit(100);
  const load = (id: string | undefined): Promise<JobView | null> => (id ? jobDetail(actor, id).catch(() => null) : Promise.resolve(null));
  const [opened, reused] = await Promise.all([load(sp.job), load(sp.reuse)]);
  const postId = sp.postId && posts.some((p) => p.id === sp.postId) ? sp.postId : (reused?.postId ?? null);

  return (
    <>
      <AdminHeader
        title="Generate media"
        description={
          <>
            Images and short videos, made in the background through LiteLLM and kept in the <Link href="/admin/media" className="link">media library</Link>.
            {user.role === "admin" && (
              <>
                {" "}
                <Link href={settingsHref("media-generation")} className="link">
                  Settings
                </Link>
              </>
            )}
          </>
        }
      />
      {sp.job && !opened && <Alert>That job was not found.</Alert>}
      <Workspace posts={posts} initialJobId={opened?.id ?? null} initialPostId={postId} reuse={reused} initialTab={sp.tab === "history" ? "history" : "create"} />
    </>
  );
}
