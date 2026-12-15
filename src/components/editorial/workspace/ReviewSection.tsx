import Link from "next/link";
import { ReviewQueue } from "@/components/seo/ReviewQueue";
import { RescanControl, UnreviewedList } from "@/components/seo/ReviewRescan";
import { Empty } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import { calendarSectionHref, keepOf, REVIEW_KEYS } from "@/lib/editorial/calendar-address-keys";
import { llmConfig } from "@/lib/llm/client";
import { reviewQueue, type QueueFilter } from "@/lib/seo-intel/drafts";
import { unreviewedArticles } from "@/lib/seo-intel/review-scan";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const OWN = Object.values(REVIEW_KEYS) as string[];

const SHOWS = [
  ["articles", "Articles waiting"],
  ["news", "News waiting"],
  ["unreviewed", "Published, not reviewed"],
  ["done", "Published drafts"],
] as const;
type Show = (typeof SHOWS)[number][0];
const TYPES = [["", "All types"], ["paragraph_edit", "Edits"], ["paragraph_add", "Additions"], ["heading", "Headings"], ["internal_link", "Links"], ["external_link", "Docs links"], ["title", "Titles"], ["meta_description", "Meta"], ["alt_text", "Alt text"]] as const;
const STATUSES = [["", "Any status"], ["ready_for_review", "Ready for review"], ["generating", "Being written"], ["generation_failed", "Failed"], ["scheduled", "Scheduled"]] as const;
const KINDS = [["", "Any kind"], ["optimize", "Optimisation of a published article"], ["new_article", "New article"]] as const;

type Filters = { show: Show; q: string; status: string; kind: string; type: string; priority: string; age: string; sort: string };

/** The section's filters from the Calendar page's address (its `v…` keys). */
export function reviewFiltersOf(raw: Raw): Filters {
  const v = (k: keyof typeof REVIEW_KEYS) => (first(raw[REVIEW_KEYS[k]]) ?? "").trim();
  const show = v("show");
  const priority = v("priority");
  const sort = v("sort");
  return {
    show: SHOWS.some(([s]) => s === show) ? (show as Show) : "articles",
    q: v("q").slice(0, 100),
    status: STATUSES.some(([s]) => s === v("status")) ? v("status") : "",
    kind: KINDS.some(([s]) => s === v("kind")) ? v("kind") : "",
    type: TYPES.some(([s]) => s === v("type")) ? v("type") : "",
    priority: priority === "high" || priority === "medium" || priority === "low" ? priority : "",
    age: v("age") === "7" || v("age") === "30" ? v("age") : "",
    sort: sort === "newest" || sort === "oldest" || sort === "changes" ? sort : "priority",
  };
}

/** True when the address carries any of the section's keys (it then opens). */
export const reviewRequested = (raw: Raw) => OWN.some((k) => first(raw[k]));

export type ReviewSectionData = {
  f: Filters;
  items: Awaited<ReturnType<typeof reviewQueue>>;
  unreviewed: Awaited<ReturnType<typeof unreviewedArticles>>;
  counts: { articles: number; news: number; unreviewed: number };
  modelConnected: boolean;
};

/** The drafts the section shows, and the counts its summary gives (waiting articles and news, unreviewed articles). */
export async function loadReview(raw: Raw): Promise<ReviewSectionData> {
  const f = reviewFiltersOf(raw);
  const filter: QueueFilter = {
    collection: f.show === "news" ? "news" : f.show === "articles" ? "blog" : undefined,
    type: f.type || undefined,
    priority: (f.priority || undefined) as QueueFilter["priority"],
    maxAgeDays: f.age ? Number(f.age) : undefined,
    sort: f.sort as QueueFilter["sort"],
    done: f.show === "done",
  };
  const [queue, articles, news, unreviewed] = await Promise.all([
    f.show === "unreviewed" ? Promise.resolve([]) : reviewQueue(filter),
    reviewQueue({ collection: "blog" }),
    reviewQueue({ collection: "news" }),
    unreviewedArticles({ q: f.show === "unreviewed" ? f.q || undefined : undefined }),
  ]);
  const items = queue.filter((i) => (!f.q || i.title.toLowerCase().includes(f.q.toLowerCase())) && (!f.status || i.status === f.status) && (!f.kind || i.kind === f.kind));
  return { f, items, unreviewed, counts: { articles: articles.length, news: news.length, unreviewed: unreviewed.length }, modelConnected: llmConfig() !== null };
}

/**
 * Editorial → Calendar → Review (D-314; was the review queue at /admin/review): AI-drafted changes waiting for the
 * owner, new articles and news as well as optimisations of published articles. Which drafts it shows is a dropdown, not
 * tabs; each draft opens its own review page (/admin/review/{id}), where it is approved or rejected.
 */
export function ReviewSection({ data, raw }: { data: ReviewSectionData; raw: Raw }) {
  const { f, items, unreviewed, counts } = data;
  const keep = keepOf(raw, OWN);
  const filtered = Boolean(f.q || f.type || f.priority || f.age || f.status || f.kind);
  const waiting = counts.articles + counts.news;
  const input = "min-h-11 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg md:min-h-9";
  return (
    <details id="review-queue" open={reviewRequested(raw)} className="mb-6 scroll-mt-24 rounded-xl border border-line bg-surface p-4 shadow-sm">
      <summary className="cursor-pointer text-base font-semibold text-fg">
        Review <span className="text-sm font-normal text-fg-muted">({waiting === 0 ? "nothing waiting" : `${counts.articles} ${counts.articles === 1 ? "article" : "articles"} and ${counts.news} news waiting`}, {counts.unreviewed} published not reviewed)</span>
      </summary>
      <p className="mt-1 text-sm text-fg-muted">AI-drafted changes waiting for you. Nothing goes live until you approve an article; approving publishes it and submits it to search engines. Open a draft to review it.</p>
      {!data.modelConnected && (
        <p role="status" className="mt-3 rounded-lg border border-line bg-surface-muted px-4 py-3 text-sm text-fg">
          No model is connected: set <code>LITELLM_BASE_URL</code> and <code>LITELLM_API_KEY</code> to start drafting (docs/LLM_GATEWAY.md). Existing drafts can still be reviewed.
        </p>
      )}

      <div className="mt-4 rounded-lg border border-line p-4">
        <h3 className="mb-2 text-sm font-semibold text-fg">Rescan for re-review</h3>
        <RescanControl waiting={unreviewed.length} />
      </div>

      <form method="get" action="/admin/calendar#review-queue" className="mb-4 mt-4 flex flex-wrap items-end gap-2" aria-label="Review filters">
        {Object.entries(keep).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <label className="grid gap-1 text-xs text-fg-subtle">
          Show
          <select name={REVIEW_KEYS.show} defaultValue={f.show} className={input}>
            {SHOWS.map(([v, l]) => <option key={v} value={v}>{v === "articles" ? `${l} (${counts.articles})` : v === "news" ? `${l} (${counts.news})` : v === "unreviewed" ? `${l} (${counts.unreviewed})` : l}</option>)}
          </select>
        </label>
        <label className="grid min-w-48 flex-1 gap-1 text-xs text-fg-subtle">Search<input type="search" name={REVIEW_KEYS.q} defaultValue={f.q} placeholder="Article title" className={input} /></label>
        {f.show !== "unreviewed" && (
          <>
            {f.show !== "done" && <label className="grid gap-1 text-xs text-fg-subtle">Status<select name={REVIEW_KEYS.status} defaultValue={f.status} className={input}>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
            {f.show === "articles" && <label className="grid gap-1 text-xs text-fg-subtle">Kind<select name={REVIEW_KEYS.kind} defaultValue={f.kind} className={input}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
            <label className="grid gap-1 text-xs text-fg-subtle">Type<select name={REVIEW_KEYS.type} defaultValue={f.type} className={input}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="grid gap-1 text-xs text-fg-subtle">Priority<select name={REVIEW_KEYS.priority} defaultValue={f.priority} className={input}><option value="">Any</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></label>
            <label className="grid gap-1 text-xs text-fg-subtle">Age<select name={REVIEW_KEYS.age} defaultValue={f.age} className={input}><option value="">Any</option><option value="7">≤ 7 days</option><option value="30">≤ 30 days</option></select></label>
            <label className="grid gap-1 text-xs text-fg-subtle">Sort<select name={REVIEW_KEYS.sort} defaultValue={f.sort} className={input}><option value="priority">Priority</option><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="changes">Most changes</option></select></label>
          </>
        )}
        <button className={buttonClass("primary", "sm")}>Apply</button>
        {filtered && <Link className={buttonClass("ghost", "sm")} href={calendarSectionHref("review-queue", keep, { [REVIEW_KEYS.show]: f.show })}>Clear</Link>}
      </form>

      {f.show === "unreviewed" ? (
        unreviewed.length ? <UnreviewedList items={unreviewed} /> : <Empty>{f.q ? "No article matches." : "Every published article has a draft waiting or was reviewed in the last 90 days."}</Empty>
      ) : items.length ? (
        <ReviewQueue items={items} />
      ) : (
        <Empty>{filtered ? "No draft matches these filters." : f.show === "done" ? "No published drafts yet." : "Nothing waiting. Drafts appear here after the weekly run, a rescan, or “Draft optimization” on a recommendation or keyword."}</Empty>
      )}
    </details>
  );
}
