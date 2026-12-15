import Link from "next/link";
import { AdminHeader, Card } from "@/components/admin/ui";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { TopicBulkBar } from "@/components/editorial/TopicBulkBar";
import { TopicItem } from "@/components/editorial/TopicItem";
import { ApiButton } from "@/components/seo/ApiButton";
import { NewCalendarItem } from "@/components/seo/NewCalendarItem";
import { buttonClass } from "@/components/ui/form";
import { getCategories } from "@/lib/categories";
import { discoveryRuns } from "@/lib/editorial/overview";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { TopicStatusSelect } from "@/components/editorial/TopicStatusSelect";
import { listTopics, TOPIC_FILTERS, TOPIC_SORTS, topicFilter, type TopicFilterId, type TopicSort } from "@/lib/editorial/topic-lifecycle";
import { istToday } from "@/lib/seo-intel/calendar";
import { TOPIC_SOURCE_LABEL } from "@/lib/editorial/source-labels";
import { isDay } from "@/lib/seo-intel/sqlutil";

export const metadata = { title: "Topics" };
export const dynamic = "force-dynamic";

const SOURCE_LABEL = TOPIC_SOURCE_LABEL;
/** Why a source gave nothing in a run (D-174), by source. */
const NOTE_LABEL: Record<string, string> = { x: "X", news: "News", gaps: "Search Console gaps", ideas: "Content ideas", dataforseo: "DataForSEO" };
const PAGE_SIZE = 50;

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");


type Params = { status: TopicFilterId; q: string; source: string; category: string; from: string; to: string; sort: TopicSort; page: number };

function readParams(sp: Record<string, string | undefined>): Params {
  return {
    status: topicFilter(sp.status),
    q: (sp.q ?? "").trim().slice(0, 100),
    source: sp.source && sp.source in SOURCE_LABEL ? sp.source : "",
    category: (sp.category ?? "").slice(0, 60),
    from: isDay(sp.from ?? null) ? sp.from! : "",
    to: isDay(sp.to ?? null) ? sp.to! : "",
    sort: sp.sort && sp.sort in TOPIC_SORTS ? (sp.sort as TopicSort) : "seen",
    page: Math.max(1, Math.floor(Number(sp.page) || 1)),
  };
}

function hrefWith(p: Params, over: Partial<Params>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...p, ...over })) {
    if (k === "status" && v === "all") continue;
    if (k === "sort" && v === "seen") continue;
    if (k === "page" && v === 1) continue;
    if (v !== "" && v !== undefined) q.set(k, String(v));
  }
  const s = q.toString();
  return `/admin/calendar/topics${s ? `?${s}` : ""}`;
}


/**
 * Editorial → Topics (D-155, D-178, D-213 / KAN-63): every topic in one list, from discovery to publication.
 * Filters by lifecycle stage (lib/editorial/topic-lifecycle.ts), search, source, category, first-seen dates and sort,
 * 50 a page; each row carries what can be done to it now, and several can be acted on at once.
 */
export default async function TopicsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const p = readParams(await searchParams);
  const tz = editorialTimeZone();
  const today = istToday();
  const [runs, list, cmsCategories] = await Promise.all([discoveryRuns(15), listTopics({ ...p, pageSize: PAGE_SIZE }), getCategories()]);
  const categories = cmsCategories.map((c) => ({ slug: c.slug, label: c.label }));
  const filtered = Boolean(p.q || p.source || p.category || p.from || p.to);
  const field = "min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
  const label = TOPIC_FILTERS.find((f) => f.id === p.status)?.label ?? "All topics";

  return (
    <>
      <AdminHeader
        title="Topics"
        description="Every topic, from discovery to publication: what validation decided and why, where it is on the calendar, and its draft. Act on one topic from its row, or select several."
        actions={
          <span className="flex flex-wrap gap-2">
            <ApiButton url="/api/admin/editorial/discovery/run" label="Run discovery" followHref />
            <ApiButton url="/api/admin/editorial/validation/run" label="Run validation" variant="ghost" confirm="Have the Editorial Strategist validate the new topics now?" followHref />
            <ApiButton url="/api/admin/editorial/selection/run" label="Run scheduling" variant="ghost" confirm="Rank the valid topics and give the best (as many as Topic ranking → At most per run allows) calendar dates now?" followHref />
          </span>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-fg-subtle">Settings:</span>
        <Link className="underline" href={calendarSettingsHref("topic-discovery")}>Discovery</Link>
        <Link className="underline" href={calendarSettingsHref("topic-validation")}>Validation</Link>
        <Link className="underline" href={calendarSettingsHref("topic-ranking")}>Ranking</Link>
      </div>

      <details className="mb-4 rounded-xl border border-line bg-surface p-4 shadow-sm" id="add-topic">
        <summary className="cursor-pointer text-base font-semibold text-fg">Add topic</summary>
        <p className="mt-1 text-sm text-fg-muted">A topic you add is validated first, like a discovered one: when valid it goes on the calendar and its draft starts; when not, it is listed under Invalid with the reason.</p>
        <div className="mt-3">
          <NewCalendarItem categories={categories} today={today} />
        </div>
      </details>

      <details className="mb-6 rounded-xl border border-line bg-surface p-4 shadow-sm">
        <summary className="cursor-pointer text-base font-semibold text-fg">
          Discovery runs <span className="text-sm font-normal text-fg-muted">({runs.length ? `last ${when(runs[0]!.at, tz)}: ${runs[0]!.status}` : "none yet"})</span>
        </summary>
        {runs.length === 0 ? (
          <p className="mt-1 text-sm text-fg-muted">No discovery run yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line text-sm text-fg-muted">
            {runs.map((r) => (
              <li key={`${r.at}-${r.runId}`} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="min-w-0 flex-1">
                  {when(r.at, tz)}: {r.status}
                  {r.trigger === "schedule" && " (scheduled)"}
                  {r.topics !== null && `, ${r.topics} topics (${r.created ?? 0} new, ${r.updated ?? 0} seen before)`}
                  {Object.keys(r.counts).length > 0 && ` · ${Object.entries(r.counts).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ")}`}
                  {r.error && ` · ${r.error}`}
                  {Object.keys(r.notes).length > 0 && (
                    <span className="mt-1 block space-y-0.5 text-xs text-fg-subtle">
                      {Object.entries(r.notes).map(([k, v]) => (
                        <span key={k} className="block [overflow-wrap:anywhere]">
                          {NOTE_LABEL[k] ?? k}: {v}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
                {r.runId && (
                  <span className="flex gap-3">
                    <Link className="underline" href={`/admin/calendar/discovery?days=30&run=${encodeURIComponent(r.runId)}#run`}>
                      funnel
                    </Link>
                    <Link className="underline" href={`/admin/crewai/runs/${r.runId}`}>
                      run
                    </Link>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </details>


      <Card className="mb-4 !p-4">
        <form method="get" action="/admin/calendar/topics" className="flex flex-wrap items-end gap-3" aria-label="Filter topics">
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Status
            <TopicStatusSelect
              value={p.status}
              className={field}
              options={[
                { id: "all", label: "All", count: list.counts.all },
                ...TOPIC_FILTERS.map((f) => ({ id: f.id, label: f.label, count: list.counts[f.id], group: f.more ? "More" : undefined })),
              ]}
            />
          </label>
          <label className="grid min-w-48 flex-1 gap-1 text-xs font-medium text-fg-muted">
            Search
            <input type="search" name="q" defaultValue={p.q} placeholder="Title or keyword" className={field} />
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Source
            <select name="source" defaultValue={p.source} className={field}>
              <option value="">Any source</option>
              {Object.entries(SOURCE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <label className="grid max-w-full grid-cols-[minmax(0,1fr)] gap-1 text-xs font-medium text-fg-muted">
            Category
            <select name="category" defaultValue={p.category} className={`${field} max-w-full`}>
              <option value="">Any category</option>
              {categories.map((c) => (
                <option key={c.slug} value={c.slug}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            First seen from
            <input type="date" name="from" defaultValue={p.from} className={field} />
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            to
            <input type="date" name="to" defaultValue={p.to} className={field} />
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Sort
            <select name="sort" defaultValue={p.sort} className={field}>
              {Object.entries(TOPIC_SORTS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </label>
          <button type="submit" className={buttonClass("primary", "sm")}>Apply</button>
          {(filtered || p.sort !== "seen") && (
            <Link className={buttonClass("ghost", "sm")} href={hrefWith(p, { q: "", source: "", category: "", from: "", to: "", sort: "seen", page: 1 })}>
              Clear
            </Link>
          )}
        </form>
      </Card>

      {list.truncated && <p role="status" className="mb-3 text-xs text-fg-muted">Only the newest 5,000 topics (by last seen) are listed.</p>}

      <Card>
        <h2 className="mb-3 text-base font-semibold text-fg">
          {label} <span className="text-sm font-normal text-fg-muted">({list.total})</span>
        </h2>
        {list.rows.length === 0 ? (
          <p className="text-sm text-fg-muted">{filtered ? "No topic matches these filters." : "No topics here."}</p>
        ) : (
          <>
            <TopicBulkBar listId="topic-list" />
            <ul id="topic-list" className="divide-y divide-line">
              {list.rows.map((t) => (
                <TopicItem key={t.id} t={t} tz={tz} today={today} categories={categories} />
              ))}
            </ul>
          </>
        )}
        {list.pages > 1 && (
          <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
            {list.page > 1 ? <Link className={buttonClass("ghost", "sm")} href={hrefWith(p, { page: list.page - 1 })}>Previous</Link> : <span />}
            <span className="text-fg-muted">
              Page {list.page} of {list.pages}
            </span>
            {list.page < list.pages ? <Link className={buttonClass("ghost", "sm")} href={hrefWith(p, { page: list.page + 1 })}>Next</Link> : <span />}
          </nav>
        )}
      </Card>
    </>
  );
}
