import Link from "next/link";
import { AdminHeader, Card, Stat, Table, td, th } from "@/components/admin/ui";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { ResultsScatter } from "@/components/editorial/ResultsScatter";
import { BarList } from "@/components/seo/Charts";
import { ApiButton } from "@/components/seo/ApiButton";
import { Empty } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import {
  metricOf,
  parseResultsQuery,
  RESULT_METRICS,
  RESULT_PERIODS,
  resultsView,
  windowStatus,
  WINDOWS,
  type Group,
  type OutcomeRow,
  type OutcomeWindow,
  type ResultMetric,
  type ResultSort,
  type ResultsQuery,
  type TopicModelRow,
  type WindowKey,
} from "@/lib/editorial/feedback";
import { editorialTimeZone } from "@/lib/editorial/pipeline";

export const metadata = { title: "Editorial results" };
export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<string, string> = { x_trend: "X trend", x_search: "X search", news: "News", gsc_gap: "Search Console gap", content_idea: "Content idea", dataforseo: "DataForSEO keyword", discovery: "Discovery", manual: "Added by a person", calendar: "From the calendar", git: "Pushed from Git", unknown: "Unknown" };
const sourceLabel = (k: string) => SOURCE_LABEL[k] ?? k;
const categoryLabel = (k: string) => (k === "none" ? "No category" : k);
const AGREEMENT_WORDS = { good: "Good", weak: "Weak", none: "None" } as const;

const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-GB", { maximumFractionDigits: d }));
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const date = (iso: string, tz: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric" });
/** A YYYY-MM-DD day (the windows are counted in whole days). */
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** The page's address with some values changed; defaults are left out so addresses stay short. */
function hrefOf(q: ResultsQuery, patch: Partial<ResultsQuery>, base = "/admin/calendar/results") {
  const next = { ...q, ...patch };
  const defaults: ResultsQuery = { period: "all", source: "", category: "", collection: "", metric: "clicks", sort: "published", dir: "desc" };
  const params = new URLSearchParams(Object.entries(next).filter(([k, v]) => v && v !== defaults[k as keyof ResultsQuery]) as [string, string][]);
  const s = params.toString();
  return s ? `${base}?${s}` : base;
}

/** Every number of a window, for its hover title. */
const windowTitle = (w: OutcomeWindow) =>
  [`${dayLabel(w.start)} – ${dayLabel(w.end)}`, `${n(w.clicks)} clicks`, `${n(w.impressions)} impressions`, w.position !== null ? `position ${n(w.position, 1)}` : "", w.sessions !== null ? `${n(w.sessions)} sessions` : ""].filter(Boolean).join(" · ");

function WindowCell({ row, k, metric, today }: { row: OutcomeRow; k: WindowKey; metric: ResultMetric; today: string }) {
  const s = windowStatus(row, k, today);
  if (s.state === "due") return <span className="block min-w-28 text-xs text-fg-subtle">Next measured on {dayLabel(s.on)}</span>;
  if (s.state === "waiting") return <span className="block min-w-28 text-xs text-fg-subtle" title="Measured once Search Console (and GA4, when connected) has synced this day.">Waiting for data through {dayLabel(s.through)}</span>;
  const w = row[k]!;
  const v = metricOf(w, metric);
  return (
    <span className="whitespace-nowrap tabular-nums text-fg" title={windowTitle(w)}>
      {v === null ? <span className="text-fg-subtle">{metric === "sessions" ? "no GA4" : "—"}</span> : metric === "position" ? n(v, 1) : n(v)}
    </span>
  );
}

function SortHeader({ q, sort, label, className = "" }: { q: ResultsQuery; sort: ResultSort; label: string; className?: string }) {
  const active = q.sort === sort;
  const nextDir = active && q.dir === "desc" ? "asc" : "desc";
  return (
    <th className={`${th} ${className}`} aria-sort={active ? (q.dir === "asc" ? "ascending" : "descending") : "none"}>
      <Link className="inline-flex items-center gap-1 hover:text-fg" href={hrefOf(q, { sort, dir: nextDir })}>
        {label}
        <span aria-hidden="true">{active ? (q.dir === "asc" ? "▲" : "▼") : ""}</span>
      </Link>
    </th>
  );
}

function Breakdown({ title, groups, label }: { title: string; groups: Group[]; label: (k: string) => string }) {
  return (
    <Card className="!p-4">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      <p className="mb-3 text-xs text-fg-subtle">Mean clicks per article in its first 28 days.</p>
      {groups.some((g) => g.measured) ? (
        <BarList
          label={title}
          items={groups.map((g) => ({ key: label(g.key), value: g.clicks28 ?? 0, hint: `${g.articles} article${g.articles === 1 ? "" : "s"}, ${g.measured} measured at 28 days${g.position28 !== null ? `, mean position ${n(g.position28, 1)}` : ""}${g.predicted !== null ? `, mean predicted ${pct(g.predicted)}` : ""}` }))}
        />
      ) : (
        <p className="text-sm text-fg-subtle">No article in these groups has 28 days of data yet.</p>
      )}
    </Card>
  );
}

/** A trained model in plain words: did it rank held-out articles better than your weights, and is it in use. */
function modelWords(m: TopicModelRow) {
  const a = m.metrics.auc_model;
  const b = m.metrics.auc_weights;
  const diff = typeof a === "number" && typeof b === "number" ? Math.round((a - b) * 1000) / 1000 : null;
  const vs = diff === null ? "was not compared with your weights" : diff > 0 ? `beat your weights by ${diff.toFixed(3)} AUC` : `did not beat your weights (${Math.abs(diff).toFixed(3)} AUC ${diff === 0 ? "difference" : "lower"})`;
  return `v${m.version} ${vs}, ${m.active ? "active" : "not used"}`;
}

/**
 * Editorial → Results (D-156, reworked in D-216 / KAN-64): what published calendar articles achieved in Search Console
 * and GA4 against the score their topic had, with headline figures, filters, a predicted-against-measured chart, a
 * sortable table with a metric switch, the breakdowns and the topic models. Every number comes from
 * lib/editorial/feedback.ts (resultsView); the page only lays it out.
 */
export default async function ResultsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const q = parseResultsQuery((await searchParams) ?? {});
  const tz = editorialTimeZone();
  const v = await resultsView(q);
  const k = v.kpis;
  const filtered = Boolean(q.source || q.category || q.collection || q.period !== "all");
  const select = "min-h-9 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
  const points = v.rows.filter((r) => r.predicted !== null && r.d28).map((r) => ({ id: r.calendarId, title: r.title, predicted: r.predicted!, clicks: r.d28!.clicks }));

  return (
    <>
      <AdminHeader
        title="Editorial results"
        description="What each published calendar article achieved in Search Console and GA4 in its first 7 and 28 days and in days 29–56, against the score its topic had when it was selected. The topic model learns from these numbers."
        actions={
          <span className="flex flex-wrap gap-2">
            <Link href={calendarSettingsHref("topic-ranking")} className={buttonClass("ghost")}>
              Ranking settings
            </Link>
            {v.total > 0 && (
              <a href={hrefOf(q, {}, "/api/admin/editorial/results/export")} className={buttonClass("secondary")} download>
                Export CSV
              </a>
            )}
            <ApiButton url="/api/admin/editorial/feedback/run" label="Measure and train now" confirm="Measure the calendar articles now and train the topic model? Nothing is changed or published." followHref />
          </span>
        }
      />

      {v.total === 0 ? (
        <Empty>
          No calendar article has been published yet. Each published calendar article is measured for its first 7 and 28 days and for days 29–56, once Search Console has synced the last day of each window.
        </Empty>
      ) : (
        <div className="space-y-6">
          <Card className="!p-4">
            <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter the results">
              <input type="hidden" name="metric" value={q.metric} />
              <input type="hidden" name="sort" value={q.sort} />
              <input type="hidden" name="dir" value={q.dir} />
              <label className="grid gap-1 text-xs font-medium text-fg-muted">
                Published
                <select name="period" defaultValue={q.period} className={select}>
                  {RESULT_PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label className="grid max-w-full grid-cols-[minmax(0,1fr)] gap-1 text-xs font-medium text-fg-muted">
                Source
                <select name="source" defaultValue={q.source} className={select}>
                  <option value="">Any source</option>
                  {v.options.sources.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
                </select>
              </label>
              <label className="grid max-w-full grid-cols-[minmax(0,1fr)] gap-1 text-xs font-medium text-fg-muted">
                Category
                <select name="category" defaultValue={q.category} className={select}>
                  <option value="">Any category</option>
                  {v.options.categories.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
                </select>
              </label>
              {v.options.collections.length > 1 && (
                <label className="grid gap-1 text-xs font-medium text-fg-muted">
                  Collection
                  <select name="collection" defaultValue={q.collection} className={select}>
                    <option value="">Any</option>
                    {v.options.collections.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
              )}
              <button type="submit" className={buttonClass("primary", "sm")}>Apply</button>
              {filtered && <Link className={buttonClass("ghost", "sm")} href={hrefOf(q, { period: "all", source: "", category: "", collection: "" })}>Clear</Link>}
            </form>
          </Card>

          <section aria-label="Headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
            <Stat label="Articles published" value={n(k.published)} hint={filtered ? `of ${n(v.total)} tracked` : undefined} />
            <Stat label="Measured at 28 days" value={n(k.measured28)} hint={k.nextDue28 ? `next on ${dayLabel(k.nextDue28)}` : undefined} />
            <Stat label="Clicks per article (28 days)" value={n(k.meanClicks28, 1)} hint="mean, Search Console" />
            <Stat label="Position (28 days)" value={n(k.meanPosition28, 1)} hint="mean; lower is better" />
            <Stat
              label="Prediction agreement"
              value={k.agreement.label ? AGREEMENT_WORDS[k.agreement.label] : "—"}
              hint={k.agreement.rho === null ? `needs 3 articles with a score and 28 days (${k.agreement.n} so far)` : `rank correlation ${k.agreement.rho.toFixed(2)} over ${k.agreement.n} articles`}
            />
            <Stat
              label="Topic model"
              value={k.activeModel ? `v${k.activeModel.version}` : "Weights"}
              hint={k.activeModel ? `active, ${k.activeModel.nSamples} articles; used only when Use the topic model is on` : v.models.length ? "the latest model did not beat your weights" : "no model trained yet: topics are scored with your weights"}
            />
          </section>
          <p className="text-xs text-fg-subtle">
            Search Console synced through {v.syncedThrough.gsc ? dayLabel(v.syncedThrough.gsc) : "never"}; GA4 {v.syncedThrough.ga4 ? `through ${dayLabel(v.syncedThrough.ga4)}` : "not connected"}. A window is recorded only once the data covers its last day; nothing is estimated.
          </p>

          {v.rows.length === 0 ? (
            <Empty>No article matches these filters.</Empty>
          ) : (
            <>
              <Card>
                <h2 className="text-base font-semibold text-fg">Predicted against measured</h2>
                <p className="mb-3 mt-1 text-sm text-fg-muted">The topic score each article had when it was selected, against its Search Console clicks in the first 28 days.</p>
                <ResultsScatter points={points} />
              </Card>

              <section aria-labelledby="articles-h" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="articles-h" className="text-base font-semibold text-fg">
                    Articles ({v.rows.length})
                  </h2>
                  <nav aria-label="Metric shown in the window columns" className="flex flex-wrap gap-1 text-sm">
                    {RESULT_METRICS.map((m) => (
                      <Link key={m.id} href={hrefOf(q, { metric: m.id })} aria-current={q.metric === m.id ? "true" : undefined} className={`rounded-md px-2.5 py-1 ${q.metric === m.id ? "bg-surface-sunken font-semibold text-fg" : "text-fg-muted hover:text-fg"}`}>
                        {m.label}
                      </Link>
                    ))}
                  </nav>
                </div>
                <Table
                  head={
                    <tr>
                      <SortHeader q={q} sort="title" label="Article" />
                      <SortHeader q={q} sort="published" label="Published" />
                      <SortHeader q={q} sort="predicted" label="Predicted" />
                      {WINDOWS.map((w) => <SortHeader key={w.key} q={q} sort={w.key} label={w.label} />)}
                    </tr>
                  }
                >
                  {v.rows.map((r) => (
                    <tr key={r.calendarId} id={`result-${r.calendarId}`} className="scroll-mt-24 target:bg-accent-soft">
                      <td className={`${td} min-w-64 [overflow-wrap:anywhere]`}>
                        {r.path ? (
                          <Link className="font-medium text-fg underline" href={r.path}>
                            {r.title}
                          </Link>
                        ) : (
                          <span className="font-medium text-fg">{r.title}</span>
                        )}
                        <span className="block text-xs text-fg-subtle">{[...(r.sourceKinds.length ? r.sourceKinds : [r.source ?? "unknown"]).map(sourceLabel), r.category, r.collection].filter(Boolean).join(" · ")}</span>
                        <span className="mt-1 flex flex-wrap gap-x-3 text-xs">
                          <Link className="link" href={`/admin/calendar?phase=all#item-${r.calendarId}`}>Calendar item</Link>
                          {r.candidateId && <Link className="link" href={`/admin/calendar/topics?status=all&q=${encodeURIComponent(r.title)}`}>Topic</Link>}
                          {r.postId && <Link className="link" href={`/admin/posts/${r.postId}`}>Edit</Link>}
                        </span>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{date(r.publishedAt, tz)}</td>
                      <td className={`${td} whitespace-nowrap tabular-nums`}>
                        {pct(r.predicted)}
                        {r.method && r.method !== "weights" && <span className="block text-xs text-fg-subtle">{r.method}</span>}
                        {v.flags[r.calendarId] === "over" && <span className="mt-1 block w-fit rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success" title="Predicted in the bottom third, clicks in the top third">Better than predicted</span>}
                        {v.flags[r.calendarId] === "under" && <span className="mt-1 block w-fit rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-strong" title="Predicted in the top third, clicks in the bottom third">Below prediction</span>}
                      </td>
                      {WINDOWS.map((w) => (
                        <td key={w.key} className={td}>
                          <WindowCell row={r} k={w.key} metric={q.metric} today={v.today} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </Table>
                <p className="text-xs text-fg-subtle">Hover a number for the whole window: its dates, clicks, impressions, position and sessions. The CSV export has every number.</p>
              </section>

              {(v.bySource.length > 1 || v.byCategory.length > 1) && (
                <div className="grid gap-4 xl:grid-cols-2">
                  {v.bySource.length > 1 && <Breakdown title="By source" groups={v.bySource} label={sourceLabel} />}
                  {v.byCategory.length > 1 && <Breakdown title="By category" groups={v.byCategory} label={categoryLabel} />}
                </div>
              )}
            </>
          )}

          {v.models.length > 0 && (
            <details className="rounded-xl border border-line bg-surface p-4">
              <summary className="cursor-pointer text-sm font-semibold text-fg">Topic models ({v.models.length})</summary>
              <ul className="mt-3 space-y-2 text-sm text-fg-muted">
                {v.models.map((m) => (
                  <li key={m.version}>
                    <span className="text-fg">{modelWords(m)}</span> · trained {date(m.createdAt, tz)} on {m.nSamples} articles
                    {m.note && <span className="block text-xs text-fg-subtle [overflow-wrap:anywhere]">{m.note}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
