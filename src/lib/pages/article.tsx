import type { Metadata } from "next";
import { FollowAndAsk } from "@/components/follow/FollowBox";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { ArticleCard } from "@/components/ArticleList";
import { AuthorCard, Avatar } from "@/components/AuthorCard";
import { Comments } from "@/components/Comments";
import { Container } from "@/components/Container";
import { CategoryIcon, ChevronDown, ClockIcon } from "@/components/icons";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { ContentTypeBadge, PreviewBadge, SponsoredBadge } from "@/components/ContentTypeBadge";
import { HowWeTested } from "@/components/HowWeTested";
import { JsonLd } from "@/components/JsonLd";
import { mdxComponents } from "@/components/Mdx";
import { MembersGate } from "@/components/MembersGate";
import { TableOfContents } from "@/components/TableOfContents";
import { TocButton } from "@/components/TocButton";
import { TagList } from "@/components/TagList";
import { AdSlot } from "@/components/integrations/AdSlot";
import { ArticleEngagement } from "@/components/integrations/ThirdPartyClient";
import { absoluteUrl, site } from "@/config/site";
import { collectionLabels, type Collection } from "@/config/taxonomy";
import { getCategoryMap, labelOf } from "@/lib/categories";
import { findRedirect } from "@/lib/redirects";
import { RelatedClickTracker } from "@/components/RelatedClickTracker";
import { HireCta } from "@/components/hire/HireCta";
import { getAuthor, getPublishedArticle, readingTimeMinutes, seriesNeighbours, type Article, type Author } from "@/lib/content";
import { relatedForArticle } from "@/lib/seo-intel/related-ab";
import { ReadingProgress } from "@/components/ReadingProgress";
import { ScrollSpy } from "@/components/ScrollSpy";
import { formatDateTime } from "@/lib/dates";
import { compileMdx } from "@/lib/mdx/compile";
import { previewPercentFor, sitePreviewPercent, splitForMembers } from "@/lib/members";
import { canonicalFor } from "@/lib/seo/canonical";
import { getSiteConfig } from "@/lib/site-config";
import { ShareLinks } from "@/components/ShareLinks";
import { articleLd, breadcrumbLd, customLd, faqPageLd } from "@/lib/seo/jsonld";
import { pageMeta, shareImages } from "@/lib/seo/metadata";

export type SlugParams = { params: Promise<{ slug: string }> };

async function load(collection: Collection, slug: string) {
  const article = await getPublishedArticle(collection, slug);
  if (!article) {
    // A renamed slug keeps working: 308 to its new URL.
    const moved = await findRedirect(`/${collection}/${slug}`);
    if (moved) permanentRedirect(moved);
    notFound();
  }
  const author = await getAuthor(article.frontmatter.author);
  if (!author) notFound();
  return { article, author };
}

export async function articleMetadata(collection: Collection, { params }: SlugParams): Promise<Metadata> {
  const { slug } = await params;
  const { article, author } = await load(collection, slug);
  const fm = article.frontmatter;
  const canonical = canonicalFor(article);
  const cardImage = fm.socialImage ?? fm.featuredImage;
  const images = shareImages(cardImage && { url: absoluteUrl(cardImage.src), width: cardImage.width, height: cardImage.height, alt: cardImage.alt });
  const section = labelOf(await getCategoryMap(), fm.category);
  // Search results use the SEO overrides, else the template for the collection (D-126); social cards prefer their
  // own, then the SEO title and the meta description.
  const meta = await pageMeta({
    type: collection,
    title: fm.title,
    description: fm.description,
    seoTitle: fm.seoTitle,
    seoDescription: fm.seoDescription,
    category: section,
    author: author.frontmatter.name,
  });
  const title = fm.seoTitle ?? fm.title;
  const description = meta.description;
  const socialTitle = fm.socialTitle ?? title;
  const socialDescription = fm.socialDescription ?? description;
  return {
    title: meta.title,
    description,
    alternates: { canonical },
    authors: [{ name: author.frontmatter.name, url: absoluteUrl(author.path) }],
    openGraph: {
      type: "article",
      url: canonical,
      siteName: site.name,
      locale: site.locale,
      title: socialTitle,
      description: socialDescription,
      publishedTime: fm.publishedAt,
      modifiedTime: fm.updatedAt,
      authors: [absoluteUrl(author.path)],
      section,
      tags: fm.tags,
      images: images.og,
    },
    twitter: { ...images.twitter, title: socialTitle, description: socialDescription },
    ...(article.preview ? { robots: { index: false, follow: false } } : fm.noindex ? { robots: { index: false, follow: true } } : {}),
  };
}

export async function ArticlePage({ collection, params }: { collection: Collection } & SlugParams) {
  const { slug } = await params;
  const { article, author } = await load(collection, slug);
  return <ArticleView article={article} author={author} collection={collection} />;
}

/** The full article layout, shared by the public page and the editor preview. */
export async function ArticleView({
  article,
  author,
  collection,
  notice,
}: {
  article: Article;
  author: Author;
  collection: Collection;
  notice?: ReactNode;
}) {
  const fm = article.frontmatter;
  // Members only: the public page is built from the preview alone; the rest is loaded for signed-in readers by
  // MembersGate and never reaches a signed-out reader. The editor preview shows the whole article.
  const membersPercent = fm.membersOnly ? previewPercentFor(fm.previewPercent, sitePreviewPercent(await (await import("@/lib/runtime-settings")).effectiveEnv())) : null;
  const split = membersPercent !== null && !article.preview ? splitForMembers(article.body, membersPercent) : null;
  const gated = Boolean(split?.rest);
  // `faq`: the FAQ blocks of exactly the body rendered here (the public preview of a members-only article), D-130.
  const { Content, headings, faq } = await compileMdx(gated ? split!.preview : article.body);
  const { config } = await getSiteConfig();
  // Presentation options (Admin → Appearance → Blog). Structured data below never depends on them.
  const a = config.blog.article;
  // v5: the ML list on the A/B arm or when the related-articles model is in use (seo-intel/related-ab.ts).
  const relatedPick = a.related.enabled ? await relatedForArticle(article, a.related.count) : { items: [], arm: null, source: "rule" };
  const related = relatedPick.items;
  const neighbours = article.preview ? null : await seriesNeighbours(article);
  const cats = await getCategoryMap();
  const category = cats.get(fm.category);
  // News desk expiry policy (per job, optional): never deletes; shows a notice with a link to newer coverage.
  const expiry = collection === "news" && article.id && !article.preview ? await (await import("@/lib/news/corrections")).newsExpiry(article.id) : null;
  // Phase 10 (D-349): "How we tested this", from the lab's verification records; none on a preview or a members-gated
  // page (the section would describe code the reader cannot see), and never an error: the section is optional.
  const tested = article.id && !article.preview && !gated ? await (await import("@/lib/editorial/verification-summary")).verificationForPost(article.id, article.body) : null;
  // D-356: the latest lab verification of the article's commands and the versions they were tested with (none when the
  // article was never verified or a command is broken now).
  const verified = article.id && !article.preview ? await (await import("@/lib/editorial/maintenance")).readerVerification(article.id).catch(() => null) : null;
  // D-356: the versions content maintenance tested go into that section's Software line; the short line under the title
  // ("Commands verified …") is only for an article the section does not cover.
  if (tested && verified) {
    const have = new Set(tested.toolVersions.map((t) => t.name.toLowerCase()));
    tested.toolVersions = [...tested.toolVersions, ...verified.versions.filter((v) => !have.has(v.name.toLowerCase()))];
  }
  const crumbs = [
    { name: "Home", path: "/" },
    { name: collectionLabels[collection], path: `/${collection}` },
    { name: fm.title, path: article.path },
  ];
  const hasToc = a.toc.enabled && headings.length >= a.toc.minHeadings;
  // D-130: FAQPage from the FAQ blocks of the body compiled above; the post's custom JSON-LD (checked again, invalid → none).
  const faqLd = faqPageLd(article.path, faq, canonicalFor(article));
  const custom = article.preview ? [] : customLd(article, author);
  const sidebarToc = hasToc && a.sidebar === "toc";
  const ads = (await (await import("@/lib/runtime-settings")).runtimeIntegrations()).adsense;

  const column = "mx-auto w-full min-w-0 max-w-reading";

  // From lg up, one three-column grid (gutter · reading column · gutter/sidebar): the header starts at the
  // reading column and runs on into the right-hand column, so long titles get more room; the body stays at
  // reading width and the table of contents sits beside the body, below the header.
  // The cover image is not shown on the article page (it stays in the editor, on cards and in social previews).
  return (
    <article>
      {!article.preview && <JsonLd data={[articleLd(article, author, category?.label), breadcrumbLd(crumbs), ...(faqLd ? [faqLd] : [])]} />}
      {!article.preview && custom.length > 0 && <JsonLd data={custom} custom />}
      {notice}
      <Container className="pt-8 sm:pt-12">
        <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,var(--container-reading))_minmax(0,1fr)] lg:gap-x-12">
          <header className={`${column} lg:col-span-2 lg:col-start-2 lg:mx-0 lg:max-w-none`}>
            {a.showBreadcrumbs && <Breadcrumbs crumbs={crumbs} />}
            <div className={`${a.showBreadcrumbs ? "mt-8" : ""} flex flex-wrap items-center gap-2`}>
              <Link href={`/category/${fm.category}`} className="inline-flex min-h-7 items-center gap-1.5 text-sm font-semibold text-accent-text hover:underline">
                <CategoryIcon name={category?.icon ?? "layers"} className="h-4 w-4" />
                {labelOf(cats, fm.category)}
              </Link>
              <ContentTypeBadge type={fm.contentType} />
              {fm.sponsored && <SponsoredBadge />}
              {article.preview && <PreviewBadge />}
            </div>
            <h1 className="mt-4 text-title font-bold text-fg text-balance [overflow-wrap:anywhere]">{fm.title}</h1>
            <p className="mt-4 text-[1.0625rem] leading-relaxed text-fg-muted text-pretty sm:text-lg">{fm.description}</p>
            <div className="mt-8 flex items-center gap-3 border-y border-line py-4">
              {a.showAuthor && <Avatar name={author.frontmatter.name} image={author.frontmatter.image} size="sm" />}
              <div className="min-w-0 text-sm leading-6">
                {a.showAuthor && (
                  <p className="font-semibold text-fg">
                    <Link href={author.path} rel="author" className="hover:underline">
                      {author.frontmatter.name}
                    </Link>
                  </p>
                )}
                <p className="flex flex-wrap items-center gap-x-2 text-fg-subtle">
                  <span>
                    <time dateTime={fm.publishedAt}>{formatDateTime(fm.publishedAt!)}</time>
                  </span>
                  {a.showUpdated && fm.updatedAt && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        Updated <time dateTime={fm.updatedAt}>{formatDateTime(fm.updatedAt)}</time>
                      </span>
                    </>
                  )}
                  {a.showReadingTime && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <ClockIcon className="h-3.5 w-3.5" /> {readingTimeMinutes(article.body)} min read
                      </span>
                    </>
                  )}
                  {verified && !tested && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span data-lab-verified>
                        Commands verified <time dateTime={verified.verifiedAt}>{formatDateTime(verified.verifiedAt)}</time>
                        {verified.versions.length > 0 && <> (tested with {verified.versions.slice(0, 4).map((v) => `${v.name} ${v.version}`).join(", ")})</>}
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>
          </header>

          <div className={`${column} pb-4 pt-8 sm:pt-10 lg:col-start-2`}>
            {fm.sponsored && fm.sponsor && (
              <p className="mb-8 rounded-lg border border-yellow-300 bg-yellow-50 p-4 text-sm leading-6 text-yellow-950 dark:border-yellow-500/30 dark:bg-yellow-500/10 dark:text-yellow-100">
                Sponsored by {fm.sponsor}. See the{" "}
                <Link href="/editorial-policy" className="font-medium underline">
                  editorial policy
                </Link>{" "}
                for how sponsored content is handled.
              </p>
            )}
            {expiry && (
              <p role="note" className="mb-8 rounded-lg border border-warning-line bg-warning-soft p-4 text-sm leading-6 text-warning-strong">
                This news may be outdated.{" "}
                {expiry.newer ? (
                  <>
                    Newer coverage:{" "}
                    <Link href={expiry.newer.path} className="font-medium underline">
                      {expiry.newer.title}
                    </Link>
                  </>
                ) : (
                  "Check the sources below for the latest information."
                )}
              </p>
            )}
            {article.preview && membersPercent !== null && (
              <p className="mb-8 rounded-lg border border-line bg-surface-muted p-4 text-sm leading-6 text-fg-muted">
                Members only: signed-out readers will see about the first {membersPercent}% of this article and a prompt to sign in. This preview shows all of it.
              </p>
            )}
            {fm.contentType === "curated" && (
              <p className="mb-8 rounded-lg border border-line bg-surface-muted p-4 text-sm leading-6 text-fg-muted">
                Curated summary: this piece summarises the sources listed at the end. Read them for full detail.
              </p>
            )}

            {hasToc && (
              <details className={`group mb-8 rounded-lg border border-line bg-surface-muted ${sidebarToc ? "xl:hidden" : ""}`}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-semibold text-fg [&::-webkit-details-marker]:hidden">
                  On this page
                  <ChevronDown className="h-4 w-4 text-fg-subtle transition-transform group-open:rotate-180" />
                </summary>
                <div className="border-t border-line px-4 pb-4 pt-3">
                  <TableOfContents headings={headings} id="toc-heading-mobile" />
                </div>
              </details>
            )}

            <div className="article-body prose max-w-none dark:prose-invert">
              <Content components={{ ...mdxComponents, nav: () => <TableOfContents headings={headings} id="toc-inline" /> }} />
              {gated && <MembersGate collection={collection} slug={article.slug} path={article.path} />}
            </div>

            {a.share.enabled && a.share.networks.length > 0 && <ShareLinks url={canonicalFor(article)} title={fm.title} networks={a.share.networks} />}

            {!article.preview && <ArticleEngagement collection={collection} slug={article.slug} />}
            {!article.preview && ads?.slots.articleEnd && <AdSlot client={ads.client} slot={ads.slots.articleEnd} test={ads.test} />}

            {tested && <HowWeTested v={tested} />}

            {fm.sources.length > 0 && (
              <section aria-labelledby="sources" className="mt-12 border-t border-line pt-8">
                <h2 id="sources" className="text-lg font-semibold text-fg">
                  Sources
                </h2>
                <ol className="mt-4 space-y-3 text-[0.9375rem] leading-6">
                  {fm.sources.map((s, i) => (
                    <li key={s.url} className="flex gap-3">
                      <span className="w-5 shrink-0 text-right font-mono text-sm text-fg-subtle">{i + 1}.</span>
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <a href={s.url} className="link" rel="noopener">
                          {s.title}
                        </a>
                        {s.publisher && <span className="text-fg-subtle"> — {s.publisher}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {fm.corrections.length > 0 && (
              <section aria-labelledby="corrections" className="mt-8 rounded-xl border border-warning-line bg-amber-50/70 p-5 sm:p-6 dark:bg-amber-500/5">
                <h2 id="corrections" className="text-lg font-semibold text-fg">
                  Corrections
                </h2>
                <ul className="mt-3 space-y-2 text-[0.9375rem] leading-6 text-fg-muted">
                  {fm.corrections.map((c) => (
                    <li key={c.date}>
                      <time dateTime={c.date} className="font-medium text-fg">
                        {formatDateTime(c.date)}
                      </time>
                      : {c.note}
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-sm">
                  <Link href="/corrections-policy" className="link">
                    How corrections work
                  </Link>
                </p>
              </section>
            )}

            {neighbours && (neighbours.prev || neighbours.next) && (
              <nav aria-label={neighbours.kind === "series" ? "More in this series" : `More in ${labelOf(cats, fm.category)}`} className="mt-12 grid gap-3 sm:grid-cols-2">
                {neighbours.prev ? (
                  <Link href={neighbours.prev.path} className="group rounded-xl border border-line p-4 hover:border-line-strong hover:bg-surface-muted">
                    <span className="text-xs font-medium text-fg-subtle"><span aria-hidden="true">← </span>{neighbours.kind === "series" ? "Previous part" : "Previous in this topic"}</span>
                    <span className="mt-1 block font-semibold text-fg group-hover:underline [overflow-wrap:anywhere]">{neighbours.prev.frontmatter.title}</span>
                  </Link>
                ) : <span className="hidden sm:block" />}
                {neighbours.next && (
                  <Link href={neighbours.next.path} className="group rounded-xl border border-line p-4 text-right hover:border-line-strong hover:bg-surface-muted">
                    <span className="text-xs font-medium text-fg-subtle">{neighbours.kind === "series" ? "Next part" : "Next in this topic"}<span aria-hidden="true"> →</span></span>
                    <span className="mt-1 block font-semibold text-fg group-hover:underline [overflow-wrap:anywhere]">{neighbours.next.frontmatter.title}</span>
                  </Link>
                )}
              </nav>
            )}

            {/* One "Follow and ask" box: new posts by email or notification, and Ask the Blog where the corner chat
                does not already offer it (D-333). */}
            {!article.preview && <FollowAndAsk placement="article" />}

            <footer className="mt-12 space-y-8 border-t border-line pt-8">
              <TagList tags={fm.tags} />
              {!article.preview && <HireCta hire={config.hireMe} category={fm.category} />}
              {a.showAuthorCard && <AuthorCard author={author} />}
            </footer>
          </div>

          {hasToc && <ScrollSpy />}
          {hasToc && (
            <TocButton>
              <TableOfContents headings={headings} id="toc-heading-pinned" />
            </TocButton>
          )}
          {!article.preview && <ReadingProgress />}
          {sidebarToc && (
            <aside className="hidden pt-10 xl:col-start-3 xl:row-start-2 xl:block">
              <div className="sticky top-[calc(var(--spacing-header)+2rem)] max-h-[calc(100dvh-var(--spacing-header)-4rem)] overflow-y-auto pb-4">
                <TableOfContents headings={headings} />
              </div>
            </aside>
          )}
        </div>
      </Container>

      {related.length > 0 && (
        <section id="related-reading" aria-labelledby="related" data-related-source={relatedPick.source} className="mt-section border-t border-line bg-surface-muted py-section">
          {relatedPick.arm && <RelatedClickTracker targetId="related-reading" arm={relatedPick.arm} />}
          <Container>
            <h2 id="related" className="text-heading font-semibold text-fg">
              Related reading
            </h2>
            <ul className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-5 sm:grid-cols-2 lg:grid-cols-3 lg:gap-6">
              {related.map((a) => (
                <li key={a.path}>
                  <ArticleCard article={a} cats={cats} headingLevel={3} />
                </li>
              ))}
            </ul>
          </Container>
        </section>
      )}

      {/* Comments come last, after Related reading (D-333). */}
      {article.id && !article.preview && (
        <Container>
          <div className={`${column} pb-4`}>
            <Comments postId={article.id} path={article.path} />
          </div>
        </Container>
      )}
    </article>
  );
}
