import type { Metadata } from "next";
import Link from "next/link";
import { Container } from "@/components/Container";
import { JsonLd } from "@/components/JsonLd";
import { PageHeader } from "@/components/PageHeader";
import { absoluteUrl, site } from "@/config/site";
import { formatDate } from "@/lib/dates";
import { htmlSitemap, type SitemapLink } from "@/lib/seo/html-sitemap";
import { breadcrumbLd } from "@/lib/seo/jsonld";
import { seoTitle, shareImages } from "@/lib/seo/metadata";
import { HTML_SITEMAP_PATH } from "@/lib/seo/sitemap";

/**
 * The readers' sitemap: every URL of sitemap.xml, grouped by section and category (src/lib/seo/html-sitemap.ts reads
 * the same entries, so the two never disagree). Always served and indexable; Admin → Appearance → Footer → Sitemap
 * link adds a footer link to it (D-121).
 */

// ISR (lib/page-cache.ts): rendered once, served from the page cache, re-rendered after 300 s (PAGE_REVALIDATE_SECONDS)
// and cleared on every replica when content or settings change.
export const revalidate = 300;

const TITLE = "Sitemap";
const crumbs = [
  { name: "Home", path: "/" },
  { name: TITLE, path: HTML_SITEMAP_PATH },
];

function description() {
  return `Everything published on ${site.name} in one place: articles, news and projects by section and topic, plus the topics, authors and site pages.`;
}

export async function generateMetadata(): Promise<Metadata> {
  const url = absoluteUrl(HTML_SITEMAP_PATH);
  const images = shareImages();
  return {
    title: await seoTitle(TITLE),
    description: description(),
    alternates: { canonical: url },
    openGraph: { type: "website", url, siteName: site.name, locale: site.locale, title: TITLE, description: description(), images: images.og },
    twitter: { ...images.twitter, title: TITLE, description: description() },
  };
}

const linkClass = "text-fg underline-offset-4 transition-colors hover:text-accent-text hover:underline [overflow-wrap:anywhere]";

function LinkList({ links, dated = false }: { links: SitemapLink[]; dated?: boolean }) {
  return (
    <ul className="mt-3 space-y-2">
      {links.map((l) => (
        <li key={l.path} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <Link href={l.path} className={linkClass}>
            {l.title}
          </Link>
          {dated && l.date && (
            <time dateTime={l.date} className="text-sm text-fg-subtle">
              {formatDate(l.date)}
            </time>
          )}
        </li>
      ))}
    </ul>
  );
}

function Block({ id, title, links }: { id: string; title: string; links: SitemapLink[] }) {
  if (links.length === 0) return null;
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h2 id={id} className="text-heading font-semibold text-fg">
        {title}
      </h2>
      <LinkList links={links} />
    </section>
  );
}

export default async function SitemapPage() {
  const map = await htmlSitemap();
  return (
    <>
      <JsonLd data={breadcrumbLd(crumbs)} />
      <PageHeader title={TITLE} description={description()} eyebrow="Archive" crumbs={crumbs} />
      <Container className="pt-10 sm:pt-12">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-3">
          <Block id="sitemap-pages" title="Pages" links={map.pages} />
          <Block id="sitemap-topics" title="Topics" links={map.topics} />
          <Block id="sitemap-authors" title="Authors" links={map.authors} />
        </div>
        {map.sections.length === 0 && <p className="mt-12 text-fg-muted">Nothing has been published yet.</p>}
        {map.sections.map((s) => (
          <section key={s.collection} aria-labelledby={`sitemap-${s.collection}`} className="mt-14 border-t border-line pt-10">
            <h2 id={`sitemap-${s.collection}`} className="text-heading font-semibold text-fg">
              {s.path ? (
                <Link href={s.path} className={linkClass}>
                  {s.label}
                </Link>
              ) : (
                s.label
              )}
            </h2>
            <div className="mt-6 grid gap-x-10 gap-y-8 lg:grid-cols-2">
              {s.groups.map((g) => (
                <div key={g.category} className="min-w-0">
                  <h3 className="text-lg font-semibold text-fg">
                    {g.path ? (
                      <Link href={g.path} className={linkClass}>
                        {g.label}
                      </Link>
                    ) : (
                      g.label
                    )}
                  </h3>
                  <LinkList links={g.articles} dated />
                </div>
              ))}
            </div>
          </section>
        ))}
        {map.manual.length > 0 && (
          <div className="mt-14 border-t border-line pt-10">
            <Block id="sitemap-manual" title="User manual" links={map.manual} />
          </div>
        )}
      </Container>
    </>
  );
}
