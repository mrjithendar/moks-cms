import { and, count, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import { LocalTime } from "@/components/LocalTime";
import Link from "@/components/admin/AdminLink";
import { FilterFold } from "@/components/admin/FilterFold";
import { AdminHeader } from "@/components/admin/ui";
import { Input, Select } from "@/components/ui/form";
import { getDb, schema } from "@/db";
import { pinActive } from "@/lib/content/pins";
import { notPreparingFromGit, preparingFromGitCount } from "@/lib/editorial/git-import";
import { POST_VIEWS, POSTS_PICKER, postStatusOf, viewTitle } from "@/lib/admin-views";
import { PagePicker } from "@/components/admin/PagePicker";
import { postCounts } from "@/lib/posts";
import { requireRole } from "@/lib/session";
import { BulkPosts } from "./BulkPosts";

export const metadata = { title: "Posts" };

type Search = { q?: string; status?: string; collection?: string; cornerstone?: string; page?: string; error?: string };
const PAGE_SIZE = 25;
const SECTION_NAMES: Record<string, string> = { blog: "Articles", news: "News", projects: "Projects" };

const like = (q: string) => `%${q.replace(/[%_\\]/g, "\\$&")}%`;

/** Sticky posts (D-128): the pin as the list shows it, under the status. */
function pinLabel(pinnedAt: Date | null, pinnedUntil: Date | null, now = new Date()) {
  if (!pinnedAt) return null;
  if (!pinnedUntil) return "Pinned";
  if (!pinActive(pinnedAt, pinnedUntil, now)) return <>Pin ended <LocalTime iso={pinnedUntil.toISOString()} /></>;
  return <>Pinned until <LocalTime iso={pinnedUntil.toISOString()} /></>;
}

export default async function PostsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireRole("admin", "author");
  // The status is a menu sub-entry of Posts since D-322 (tabs on this page before): `all` and none list every post.
  const { q = "", status: view = "", collection = "", cornerstone: rawCornerstone, page: rawPage, error } = await searchParams;
  // "1": cornerstone articles only (D-127); anything else lists every post.
  const cornerstone = rawCornerstone === "1" ? "1" : "";
  const status = postStatusOf(view);
  const page = Math.max(1, Math.floor(Number(rawPage) || 1));
  const db = await getDb();
  const where = and(
    user.role === "author" ? eq(schema.post.authorId, user.id) : undefined,
    status === "trash" ? isNotNull(schema.post.deletedAt) : isNull(schema.post.deletedAt),
    status && status !== "trash" ? eq(schema.post.status, status) : undefined,
    collection ? eq(schema.post.collection, collection) : undefined,
    cornerstone ? eq(schema.post.cornerstone, true) : undefined,
    q.trim() ? or(ilike(schema.post.title, like(q.trim())), ilike(schema.post.slug, like(q.trim()))) : undefined,
    // D-199: an article pushed from Git is listed once it is ready for review; until then it is in the calendar.
    status === "trash" ? undefined : notPreparingFromGit(),
  );
  const [rows, [total], counts, fromGit] = await Promise.all([
    db
      .select({ post: schema.post, author: schema.user.name })
      .from(schema.post)
      .leftJoin(schema.user, eq(schema.user.id, schema.post.authorId))
      .where(where)
      .orderBy(desc(sql`coalesce(${schema.post.deletedAt}, ${schema.post.savedAt})`))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ n: count() }).from(schema.post).where(where),
    postCounts(),
    preparingFromGitCount(db),
  ]);
  const pages = Math.max(1, Math.ceil((total?.n ?? 0) / PAGE_SIZE));
  const href = (over: Partial<Search>) => {
    const p = new URLSearchParams(Object.entries({ q, status: view === "all" ? "all" : status, collection, cornerstone, ...over }).filter(([, v]) => v) as [string, string][]);
    const s = p.toString();
    return s ? `/admin/posts?${s}` : "/admin/posts";
  };
  const allCount = Object.entries(counts).filter(([k]) => k !== "trash").reduce((n, [, c]) => n + c, 0);
  const shown = status ? (counts[status] ?? 0) : allCount;
  const name = viewTitle(POST_VIEWS, status || (view === "all" ? "all" : undefined));

  return (
    <>
      <AdminHeader
        title={name ? `Posts · ${name}` : "Posts"}
        description={<>Write, review, schedule and publish articles, news and projects. {shown === 1 ? "1 post" : `${shown} posts`} {status === "trash" ? "in the trash" : name ? "with this status" : "in all"}.</>}
        actions={<>
          <Link href="/admin/posts/seo" className="inline-flex items-center rounded-xl border border-line-strong px-4 py-2.5 text-sm font-semibold">Bulk SEO editing</Link>
          <Link href="/admin/posts/new" className="inline-flex items-center rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent">New post</Link>
        </>}
      />
      <PagePicker label="Show" options={POSTS_PICKER} current={status || "all"} />
      {error && <p role="alert" className="mb-4 rounded-xl border border-danger-line bg-danger-soft p-3 text-sm text-danger-strong">{error}</p>}
      {fromGit > 0 && (
        <p className="mb-4 rounded-xl border border-line bg-surface-muted px-4 py-3 text-sm text-fg-muted">
          {fromGit === 1 ? "1 article pushed from Git is" : `${fromGit} articles pushed from Git are`} getting images and checks in the{" "}
          <Link className="underline" href="/admin/calendar?status=in_progress&source=git">editorial calendar</Link>. {fromGit === 1 ? "It shows" : "They show"} here once ready for review.
        </p>
      )}
      <FilterFold
        clearHref={href({ q: "", collection: "", cornerstone: "", page: "" })}
        active={[
          ...(q.trim() ? [{ label: `Contains “${q.trim()}”`, href: href({ q: "", page: "" }) }] : []),
          ...(collection ? [{ label: `Section: ${SECTION_NAMES[collection] ?? collection}`, href: href({ collection: "", page: "" }) }] : []),
          ...(cornerstone ? [{ label: "Cornerstone only", href: href({ cornerstone: "", page: "" }) }] : []),
        ]}
      >
        {/* On a phone (D-335): the search box and its button on one row, the two selects side by side under it. */}
        <form className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_180px_180px_auto]">
          {(status || view === "all") && <input type="hidden" name="status" value={status || "all"} />}
          <div className="col-span-2 flex gap-2 sm:contents">
            <Input name="q" defaultValue={q} placeholder="Search title or slug" aria-label="Search posts" className="min-w-0 flex-1" />
            <button type="submit" className="min-h-11 shrink-0 rounded-xl border border-line-strong px-4 text-sm font-semibold sm:order-last">Search</button>
          </div>
          <Select name="collection" defaultValue={collection} aria-label="Section">
            <option value="">All sections</option>
            <option value="blog">Articles</option>
            <option value="news">News</option>
            <option value="projects">Projects</option>
          </Select>
          <Select name="cornerstone" defaultValue={cornerstone} aria-label="Cornerstone">
            <option value="">All posts</option>
            <option value="1">Cornerstone only</option>
          </Select>
        </form>
      </FilterFold>
      <BulkPosts
        trash={status === "trash"}
        rows={rows.map(({ post, author }) => ({
          id: post.id,
          title: post.title,
          collection: post.collection,
          slug: post.slug,
          status: post.status,
          category: post.category,
          pinned: pinLabel(post.pinnedAt, post.pinnedUntil),
          author: author ?? "—",
          saved: <LocalTime iso={(post.deletedAt ?? post.savedAt).toISOString()} />,
          scheduledFor: post.status === "scheduled" && post.publishedAt ? <LocalTime iso={post.publishedAt.toISOString()} /> : null,
          cover: post.featuredImage?.src ?? null,
          cornerstone: post.cornerstone,
        }))}
      />
      {pages > 1 && (
        <nav aria-label="Pages" className="mt-6 flex items-center justify-between gap-4 text-sm">
          {page > 1 ? <Link prefetch={false} href={href({ page: String(page - 1) })} className="rounded-lg px-3 py-2 font-medium underline">← Newer</Link> : <span />}
          <span className="text-fg-muted">Page {page} of {pages}</span>
          {page < pages ? <Link prefetch={false} href={href({ page: String(page + 1) })} className="rounded-lg px-3 py-2 font-medium underline">Older →</Link> : <span />}
        </nav>
      )}
    </>
  );
}
