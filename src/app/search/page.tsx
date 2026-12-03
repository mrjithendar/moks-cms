import type { Metadata } from "next";
import { Container } from "@/components/Container";
import { PageHeader } from "@/components/PageHeader";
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

export default function SearchPage() {
  return (
    <>
      <PageHeader title="Search" description="Find articles, news and projects by title, topic or tag." eyebrow="Archive" narrow />
      <Container narrow className="py-12">
        <SearchBox />
      </Container>
    </>
  );
}
