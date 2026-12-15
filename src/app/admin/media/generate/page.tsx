import { and, desc, eq, isNull } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin/ui";
import { PagePicker } from "@/components/admin/PagePicker";
import { MEDIA_PICKER } from "@/lib/admin-views";
import { Alert } from "@/components/ui/form";
import { getDb, schema } from "@/db";
import { actorOf } from "@/lib/admin";
import { jobDetail, type JobView } from "@/lib/media-gen/jobs";
import { generateTabTarget } from "@/lib/media-gen/legacy-generate-addresses";
import { requireRole } from "@/lib/session";
import { settingsHref } from "@/lib/settings-areas";
import { Workspace } from "./Workspace";

export const metadata = { title: "Generate media" };

/**
 * Media → Generate (D-112): images and video made in the background through LiteLLM, by the Visual crew. The job
 * history is Media → Generation history (./history, D-319; a tab of this page before).
 */
export default async function GenerateMediaPage({ searchParams }: { searchParams: Promise<{ job?: string; reuse?: string; postId?: string; tab?: string } & Record<string, string | undefined>> }) {
  const user = await requireRole("admin", "author");
  const sp = await searchParams;
  const moved = generateTabTarget(sp);
  if (moved) redirect(moved);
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
        breadcrumbs={[{ href: "/admin/media", label: "Media" }]}
        description={
          <>
            Images and short videos, made in the background through LiteLLM and kept in the <Link href="/admin/media" className="link">media library</Link>. Every job is in{" "}
            <Link href="/admin/media/generate/history" className="link">
              Generation history
            </Link>
            .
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
      <PagePicker label="Show" options={MEDIA_PICKER} current={"generate"} />
      {sp.job && !opened && <Alert>That job was not found.</Alert>}
      <Workspace posts={posts} initialJobId={opened?.id ?? null} initialPostId={postId} reuse={reused} />
    </>
  );
}
