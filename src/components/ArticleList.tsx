import Link from "next/link";
import { readingTimeMinutes, type Article } from "@/lib/content";
import { formatDate } from "@/lib/dates";
import { getCategoryMap, labelOf, type CategoryInfo } from "@/lib/categories";
import { getSiteConfig } from "@/lib/site-config";
import type { SiteConfig } from "@/lib/site-config/schema";
import { CoverImage } from "./CoverImage";
import { ContentTypeBadge, PinnedBadge, PreviewBadge, SponsoredBadge } from "./ContentTypeBadge";
import { ArrowRight, RssIcon } from "./icons";

export type CardDisplay = SiteConfig["blog"]["listing"];

/** Card presentation used when no configuration is passed (matches the default configuration). */
const DEFAULT_DISPLAY: CardDisplay = { layout: "grid", columns: 3, pageSize: 12, excerptLines: 3, coverAspect: "16/9", showDate: true, showReadingTime: true, showCategory: true, showType: true, maxPinned: null, showPinnedLabel: false };

const CLAMP = ["", "line-clamp-1", "line-clamp-2", "line-clamp-3", "line-clamp-4"];

function Meta({ article, display }: { article: Article; display: CardDisplay }) {
  const fm = article.frontmatter;
  const parts = [
    display.showDate && <time key="d" dateTime={fm.publishedAt}>{formatDate(fm.publishedAt!)}</time>,
    display.showReadingTime && <span key="r">{readingTimeMinutes(article.body)} min read</span>,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return <p className="flex flex-wrap items-center gap-x-2 text-sm text-fg-subtle">{parts.flatMap((p, i) => (i ? [<span key={`s${i}`} aria-hidden="true">·</span>, p] : [p]))}</p>;
}

type Cats = Map<string, CategoryInfo>;

function Kicker({ article, cats, display }: { article: Article; cats: Cats; display: CardDisplay }) {
  const fm = article.frontmatter;
  // Only posts a listing moved to the top carry `pinned` (lib/content/pins.ts, D-128); the label is optional.
  const pinned = display.showPinnedLabel && article.pinned === true;
  // Disclosures (sponsored, preview) always show, whatever the display options.
  if (!display.showCategory && !display.showType && !fm.sponsored && !article.preview && !pinned) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {pinned && <PinnedBadge />}
      {display.showCategory && <span className="text-sm font-medium text-accent-text">{labelOf(cats, fm.category)}</span>}
      {display.showType && <ContentTypeBadge type={fm.contentType} />}
      {fm.sponsored && <SponsoredBadge />}
      {article.preview && <PreviewBadge />}
    </div>
  );
}

/**
 * Whole card is one link target (title link stretched), keeping a single accessible name; a visible focus ring goes
 * round the whole card when its link has keyboard focus. On phones the card is a compact row with a small thumbnail
 * beside the title instead of a full-width cover (D-333).
 */
export function ArticleCard({ article, cats, headingLevel = 2, display = DEFAULT_DISPLAY }: { article: Article; cats: Cats; headingLevel?: 2 | 3; display?: CardDisplay }) {
  const fm = article.frontmatter;
  const Heading = headingLevel === 2 ? "h2" : "h3";
  if (display.layout === "list") return <ArticleRow article={article} cats={cats} Heading={Heading} display={display} />;
  return (
    <article className={`group relative h-full overflow-hidden rounded-xl border border-line bg-surface transition-colors hover:border-line-strong ${FOCUS_RING} ${display.coverAspect !== "none" ? "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_5.5rem] max-sm:gap-3 max-sm:p-4" : ""} sm:flex sm:flex-col`}>
      {display.coverAspect !== "none" && (
        <CoverImage
          article={article}
          category={cats.get(fm.category)}
          aspect={display.coverAspect}
          sizes="(min-width: 1024px) 400px, (min-width: 640px) 50vw, 88px"
          className="border-line max-sm:col-start-2 max-sm:row-start-1 max-sm:aspect-square! max-sm:self-start max-sm:rounded-lg max-sm:border sm:border-b"
        />
      )}
      <div className={`flex flex-1 flex-col gap-2 sm:gap-3 sm:p-5 ${display.coverAspect !== "none" ? "max-sm:col-start-1 max-sm:row-start-1" : "p-4"}`}>
        <Kicker article={article} cats={cats} display={display} />
        <div className="flex-1">
          <Heading className="text-base font-semibold leading-snug tracking-tight text-fg [overflow-wrap:anywhere] sm:text-lg">
            <Link href={article.path} className="after:absolute after:inset-0 after:rounded-xl group-hover:underline group-hover:decoration-1 group-hover:underline-offset-4 focus-visible:outline-none group-has-[:focus-visible]:underline">
              {fm.title}
            </Link>
          </Heading>
          {display.excerptLines > 0 && <p className={`mt-1.5 ${CLAMP[display.excerptLines]} text-[0.9375rem] leading-6 text-fg-muted max-sm:line-clamp-2 max-sm:text-sm sm:mt-2`}>{fm.description}</p>}
        </div>
        <Meta article={article} display={display} />
      </div>
    </article>
  );
}

/** Keyboard focus on a card's (stretched) title link outlines the whole card. */
const FOCUS_RING = "has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-accent";

/** List layout: a compact row with a small cover beside the text (stacked on phones). */
function ArticleRow({ article, cats, Heading, display }: { article: Article; cats: Cats; Heading: "h2" | "h3"; display: CardDisplay }) {
  const fm = article.frontmatter;
  return (
    <article className={`group relative grid border-b border-line py-5 first:pt-0 sm:grid-cols-[minmax(0,1fr)_12rem] sm:gap-6 sm:py-6 ${FOCUS_RING} ${display.coverAspect !== "none" ? "grid-cols-[minmax(0,1fr)_5.5rem] gap-3" : "gap-4"}`}>
      <div className="min-w-0 space-y-2.5">
        <Kicker article={article} cats={cats} display={display} />
        <Heading className="text-lg font-semibold leading-snug tracking-tight text-fg [overflow-wrap:anywhere] sm:text-xl">
          <Link href={article.path} className="after:absolute after:inset-0 group-hover:underline group-hover:decoration-1 group-hover:underline-offset-4 focus-visible:outline-none group-has-[:focus-visible]:underline">
            {fm.title}
          </Link>
        </Heading>
        {display.excerptLines > 0 && <p className={`${CLAMP[display.excerptLines]} text-[0.9375rem] leading-6 text-fg-muted max-sm:line-clamp-2 max-sm:text-sm`}>{fm.description}</p>}
        <Meta article={article} display={display} />
      </div>
      {display.coverAspect !== "none" && (
        <CoverImage article={article} category={cats.get(fm.category)} aspect={display.coverAspect} sizes="(min-width: 640px) 192px, 88px" className="self-start rounded-lg border border-line max-sm:aspect-square!" />
      )}
    </article>
  );
}

/** Lead story: cover beside the text on large screens, stacked on phones. */
export function FeaturedArticle({ article, cats, headingLevel = 3, display = DEFAULT_DISPLAY }: { article: Article; cats: Cats; headingLevel?: 2 | 3; display?: CardDisplay }) {
  const fm = article.frontmatter;
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <article className={`group relative grid overflow-hidden rounded-xl border border-line bg-surface transition-colors hover:border-line-strong lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] ${FOCUS_RING}`}>
      <CoverImage
        article={article}
        category={cats.get(fm.category)}
        sizes="(min-width: 1024px) 640px, 100vw"
        priority
        aspect={display.coverAspect === "none" ? "16/9" : display.coverAspect}
        className="border-b border-line max-sm:aspect-[2/1]! lg:aspect-auto! lg:h-full lg:min-h-[320px] lg:border-b-0 lg:border-r"
      />
      <div className="flex flex-col p-4 sm:p-8">
        <Kicker article={article} cats={cats} display={display} />
        <Heading className="mt-2 text-xl sm:mt-4 sm:text-2xl font-semibold leading-tight tracking-tight text-fg sm:text-[1.75rem] [overflow-wrap:anywhere]">
          <Link href={article.path} className="after:absolute after:inset-0 after:rounded-xl group-hover:underline group-hover:decoration-1 group-hover:underline-offset-4 focus-visible:outline-none group-has-[:focus-visible]:underline">
            {fm.title}
          </Link>
        </Heading>
        <p className="mt-3 line-clamp-2 text-base leading-7 text-fg-muted sm:line-clamp-none">{fm.description}</p>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-3 sm:pt-6">
          <Meta article={article} display={display} />
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent-text" aria-hidden="true">
            Read article <ArrowRight className="h-4 w-4" />
          </span>
        </div>
      </div>
    </article>
  );
}

/** Grid or list of cards, presented as configured in Admin → Appearance → Blog (overridable per use). */
export async function ArticleList({
  articles,
  emptyText,
  headingLevel = 2,
  layout,
  phoneLimit,
}: {
  articles: Article[];
  emptyText: string;
  headingLevel?: 2 | 3;
  layout?: "grid" | "list";
  /** Phones show only the first `phoneLimit` items (the rest from sm up), e.g. 4 of the home page's 7 latest posts. */
  phoneLimit?: number;
}) {
  if (articles.length === 0) return <EmptyState text={emptyText} />;
  const [cats, { config }] = await Promise.all([getCategoryMap(), getSiteConfig()]);
  const display = { ...config.blog.listing, ...(layout ? { layout } : {}) };
  if (display.layout === "list") {
    return (
      <ul>
        {articles.map((a, i) => (
          <li key={a.path} className={phoneLimit !== undefined && i >= phoneLimit ? "max-sm:hidden" : undefined}>
            <ArticleCard article={a} cats={cats} headingLevel={headingLevel} display={display} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className={`grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 sm:gap-5 lg:gap-6 ${display.columns === 3 ? "lg:grid-cols-3" : ""}`}>
      {articles.map((a, i) => (
        <li key={a.path} className={phoneLimit !== undefined && i >= phoneLimit ? "max-sm:hidden" : undefined}>
          <ArticleCard article={a} cats={cats} headingLevel={headingLevel} display={display} />
        </li>
      ))}
    </ul>
  );
}

export function EmptyState({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-line-strong px-6 py-12 text-center">
      <p className="text-base font-semibold text-fg">{text}</p>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-fg-muted">New articles appear here as soon as they are published.</p>
      <a href="/feed.xml" className="mt-5 inline-flex items-center gap-2 text-sm font-semibold text-accent-text hover:underline">
        <RssIcon className="h-4 w-4" /> Follow the RSS feed
      </a>
    </div>
  );
}
