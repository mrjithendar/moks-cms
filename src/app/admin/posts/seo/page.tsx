import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { FilterFold } from "@/components/admin/FilterFold";
import { AdminHeader } from "@/components/admin/ui";
import { PagePicker } from "@/components/admin/PagePicker";
import { POSTS_PICKER } from "@/lib/admin-views";
import { Button, Select } from "@/components/ui/form";
import { collections } from "@/config/taxonomy";
import { getDb, schema } from "@/db";
import { getCategories } from "@/lib/categories";
import { DESCRIPTION_CHARS } from "@/lib/seo-intel/technical";
import { requireRole } from "@/lib/session";
import { BulkSeo } from "./BulkSeo";

export const metadata = { title: "Bulk SEO editing" };

type Search = { collection?: string; category?: string; missingTitle?: string; missingDescription?: string; noindex?: string; page?: string };
const PAGE_SIZE = 25;
const SECTIONS: Record<(typeof collections)[number], string> = { blog: "Articles", news: "News", projects: "Projects" };

/**
 * Bulk SEO editing (D-123): the search title, meta description and noindex of many posts in one table. Each changed
 * row is saved like the editor's Save / Update (bulkSeoAction in ../actions.ts). Authors see their own posts only.
 */
export default async function BulkSeoPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requireRole("admin", "author");
  const sp = await searchParams;
  const categories = await getCategories();
  const collection = collections.find((c) => c === sp.collection) ?? "";
  const category = categories.some((c) => c.slug === sp.category) ? sp.category! : "";
  const missingTitle = sp.missingTitle === "1" ? "1" : "";
  const missingDescription = sp.missingDescription === "1" ? "1" : "";
  const noindex = sp.noindex === "1" ? "1" : "";
  const page = Math.max(1, Math.floor(Number(sp.page) || 1));
  // "Short" is what the SEO checks flag (lib/seo-intel/technical.ts and the article audit): under 70 characters.
  // Below 50 the post cannot be published at all (lib/seo/field-limits.ts, the editor's 50–160).
  const short = DESCRIPTION_CHARS.min;

  const db = await getDb();
  const where = and(
    user.role === "author" ? eq(schema.post.authorId, user.id) : undefined,
    isNull(schema.post.deletedAt),
    collection ? eq(schema.post.collection, collection) : undefined,
    category ? eq(schema.post.category, category) : undefined,
    missingTitle ? sql`coalesce(trim(${schema.post.seoTitle}), '') = ''` : undefined,
    // Missing (no meta description: the summary is used) or shorter than the SEO checks' minimum.
    missingDescription ? sql`char_length(coalesce(trim(${schema.post.seoDescription}), '')) < ${short}` : undefined,
    noindex ? eq(schema.post.noindex, true) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: schema.post.id,
        title: schema.post.title,
        description: schema.post.description,
        collection: schema.post.collection,
        slug: schema.post.slug,
        status: schema.post.status,
        category: schema.post.category,
        version: schema.post.version,
        seoTitle: schema.post.seoTitle,
        seoDescription: schema.post.seoDescription,
        noindex: schema.post.noindex,
      })
      .from(schema.post)
      .where(where)
      .orderBy(desc(schema.post.savedAt))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ n: count() }).from(schema.post).where(where),
  ]);
  const pages = Math.max(1, Math.ceil((total?.n ?? 0) / PAGE_SIZE));
  const filters = { collection, category, missingTitle, missingDescription, noindex };
  const href = (p: number) => {
    const q = new URLSearchParams(Object.entries({ ...filters, page: p > 1 ? String(p) : "" }).filter(([, v]) => v));
    const s = q.toString();
    return s ? `/admin/posts/seo?${s}` : "/admin/posts/seo";
  };
  const labels = new Map(categories.map((c) => [c.slug, c.label]));

  return (
    <>
      <AdminHeader
        title="Bulk SEO editing"
        breadcrumbs={[{ href: "/admin/posts", label: "Posts" }]}
        description="Edit the search title, meta description and noindex of many posts at once. Only changed rows are saved, each with the same checks as the editor and a new revision."
      />
      <PagePicker label="Show" options={POSTS_PICKER} current={"seo"} />
      {/* On a phone the filters fold under one button (D-335), so the first post's card is on the first screen. */}
      <FilterFold count={[collection, category, missingTitle, missingDescription, noindex].filter(Boolean).length}>
      <form className="flex flex-wrap items-center gap-3" aria-label="Filter posts">
        <label className="sr-only" htmlFor="f-collection">Section</label>
        <div className="w-full min-[420px]:w-44">
          <Select id="f-collection" name="collection" defaultValue={collection}>
            <option value="">All sections</option>
            {collections.map((c) => <option key={c} value={c}>{SECTIONS[c]}</option>)}
          </Select>
        </div>
        <label className="sr-only" htmlFor="f-category">Category</label>
        <div className="w-full min-[420px]:w-52">
          <Select id="f-category" name="category" defaultValue={category}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
          </Select>
        </div>
        <label className="flex min-h-10 items-center gap-2 px-1 text-sm text-fg-muted">
          <input type="checkbox" name="missingTitle" value="1" defaultChecked={Boolean(missingTitle)} /> Missing SEO title
        </label>
        <label className="flex min-h-10 items-center gap-2 px-1 text-sm text-fg-muted">
          <input type="checkbox" name="missingDescription" value="1" defaultChecked={Boolean(missingDescription)} /> Missing or short meta description (under {short})
        </label>
        <label className="flex min-h-10 items-center gap-2 px-1 text-sm text-fg-muted">
          <input type="checkbox" name="noindex" value="1" defaultChecked={Boolean(noindex)} /> Hidden from search (noindex)
        </label>
        <Button type="submit" variant="secondary">Filter</Button>
      </form>
      </FilterFold>
      <BulkSeo
        key={href(page)}
        shortBelow={short}
        total={total?.n ?? 0}
        pagination={{ page, pages, newer: page > 1 ? href(page - 1) : null, older: page < pages ? href(page + 1) : null }}
        rows={rows.map((r) => ({ ...r, categoryLabel: labels.get(r.category) ?? r.category }))}
      />
    </>
  );
}
