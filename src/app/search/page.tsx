import type { Metadata } from "next";
import { Container } from "@/components/Container";
import { PageHeader } from "@/components/PageHeader";
import { askForSearch } from "@/components/ask/AskBlog";
import { getCategories } from "@/lib/categories";
import { getPublishedContent, publishedTags } from "@/lib/content";
import { absoluteUrl } from "@/config/site";
import { SEARCH_PAGE } from "@/lib/pages/listings";
import { pageMeta } from "@/lib/seo/metadata";
import { SearchBox } from "./SearchBox";

// Rendered per request so runtime integration settings (GA4, verification) apply here too.
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  // The Search page template (Admin → Appearance, D-126), else "Search | Site" as before.
  const { title, description } = await pageMeta({ type: "search", ...SEARCH_PAGE });
  return {
    title,
    description,
    alternates: { canonical: absoluteUrl("/search") },
    // Search result pages are not useful in search engines.
    robots: { index: false, follow: true },
  };
}

type Props = { searchParams: Promise<{ q?: string | string[] }> };

/**
 * Search (D-333): a shareable /search?q=… link fills the box and shows its results; an empty box suggests topics,
 * popular tags and recent posts; when nothing matches, Ask the Blog is offered (if it is on).
 */
export default async function SearchPage({ searchParams }: Props) {
  const raw = (await searchParams).q;
  const q = (Array.isArray(raw) ? raw[0] : raw)?.slice(0, 200) ?? "";
  const [categories, tags, recent, ask] = await Promise.all([
    getCategories(),
    publishedTags().catch(() => []),
    getPublishedContent().catch(() => []),
    askForSearch(),
  ]);
  const suggestions = {
    topics: categories.map((c) => ({ label: c.label, href: `/category/${c.slug}` })),
    tags: tags.slice(0, 8).map((t) => t.label),
    recent: recent.slice(0, 5).map((a) => ({ title: a.frontmatter.title, path: a.path })),
  };
  return (
    <>
      <PageHeader compact title="Search" description="Find articles, news and projects by title, topic or tag." narrow />
      <Container narrow className="py-6 sm:py-10">
        <SearchBox initialQuery={q} suggestions={suggestions} ask={ask} />
      </Container>
    </>
  );
}
