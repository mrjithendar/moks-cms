import Link from "@/components/admin/AdminLink";
import { PhoneSort } from "@/components/admin/PhoneSort";
import { Card, Stat, Table, td, th } from "@/components/admin/ui";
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
import { calendarItemHref } from "@/lib/editorial/outcome-actions";
import { sourceLabel } from "@/lib/editorial/source-labels";
import { calendarSectionHref, COVERAGE_PAGE_KEY, RESULTS_KEYS } from "@/lib/editorial/calendar-address-keys";
import { topicCoveragePage, type CoveragePage } from "@/lib/seo-intel/topic-coverage";
import { CostOverviewDetails, money } from "./CostParts";
import { COVERAGE_PAGE_SIZE, TopicCoverageCard } from "./TopicCoverageCard";
import { PROVIDER_LABEL, type ArticleCitations } from "@/lib/seo-intel/ai-citations";
import { conversionsLabel, costPerClickLabel, decayLabel, usd4, type ArticleRoi, type CohortRoi, type RoiView } from "@/lib/editorial/roi";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** The Results query from the Calendar page's address (its `r…` keys). */
export const resultsQueryOf = (raw: Raw) => parseResultsQuery(Object.fromEntries(Object.entries(RESULTS_KEYS).map(([k, key]) => [k, first(raw[key])])));
/** True when the address carries any of the section's keys (it then opens). */
export const resultsRequested = (raw: Raw) => Object.values(RESULTS_KEYS).some((k) => first(raw[k]));

const categoryLabel = (k: string) => (k === "none" ? "No category" : k);
const AGREEMENT_WORDS = { good: "Good", weak: "Weak", none: "None" } as const;

const n = (v: number | null | undefined, d = 0) => (v === null || v === undefined ? "—" : v.toLocaleString("en-GB", { maximumFractionDigits: d }));
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const date = (iso: string, tz: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric" });
/** A YYYY-MM-DD day (the windows are counted in whole days). */
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** One size for every button on the page (the owner asked for no bigger or smaller ones), 2026-12-15. */
const BUTTON = "sm" as const;

const DEFAULTS: ResultsQuery = { period: "all", source: "", category: "", collection: "", metric: "clicks", sort: "published", dir: "desc" };
/** The section's address with some values changed: the Calendar's other keys are kept; defaults other than the period are left out. */
function hrefOf(q: ResultsQuery, patch: Partial<ResultsQuery>, keep: Record<string, string>) {
  const next = { ...q, ...patch };
  const params = new URLSearchParams(keep);
  // The period is always set, so a link says which period it shows.
  for (const [k, v] of Object.entries(next)) if (v && (k === "period" || v !== DEFAULTS[k as keyof ResultsQuery])) params.set(RESULTS_KEYS[k as keyof ResultsQuery], v);
  return calendarSectionHref("results", Object.fromEntries(params.entries()), {});
}
/** The CSV export of the same rows (its route reads the plain keys). */
function exportHref(q: ResultsQuery) {
  const params = new URLSearchParams(Object.entries(q).filter(([k, v]) => v && v !== DEFAULTS[k as keyof ResultsQuery]) as [string, string][]);
  const s = params.toString();
  return `/api/admin/editorial/results/export${s ? `?${s}` : ""}`;
}

/** The cohort CSV (one row per source, category and month of publication) for the same filters. */
function cohortExportHref(q: ResultsQuery) {
  const h = exportHref(q);
  return `${h}${h.includes("?") ? "&" : "?"}kind=cohorts`;
}

/** KAN-173 (D-399): what the article cost against what it brought, in the Articles table's Return column. */
function RoiCell({ roi }: { roi: ArticleRoi | undefined }) {
  if (!roi) return <span className="text-fg-subtle">—</span>;
  return (
    <span className="block min-w-36 space-y-0.5 text-xs text-fg-muted" data-testid="roi-cell">
      <span className="block text-sm tabular-nums text-fg">{roi.costRuns > 0 ? usd4(roi.costUsd) : "no AI cost recorded"}</span>
      <span className="block">Per click, 28 days: {costPerClickLabel(roi.costPerClick28)}</span>
      <span className="block">Per click, 90 days: {costPerClickLabel(roi.costPerClick90)}</span>
      <span className="block">Key events: {conversionsLabel(roi.conversions28)} in 28 days, {conversionsLabel(roi.conversions90)} in 90 days</span>
      {roi.decay.state === "decaying" ? (
        <span className="mt-1 block w-fit rounded-full bg-warning-soft px-2 py-0.5 font-medium text-warning-strong" title={`Found by the site analysis of ${dayLabel(roi.decay.analysisDate)}`}>{decayLabel(roi.decay)}</span>
      ) : (
        <span className="block text-fg-subtle">{decayLabel(roi.decay)}</span>
      )}
    </span>
  );
}

const COHORT_TITLES = { bySource: "By source", byCategory: "By category", byMonth: "By month published" } as const;

/** KAN-173 (D-399): cost against organic clicks and key events per cohort, one expandable section of Results. */
function RoiCohorts({ roi, q }: { roi: RoiView; q: ResultsQuery }) {
  const t = roi.totals;
  const label = (kind: keyof typeof COHORT_TITLES, k: string) => (kind === "bySource" ? sourceLabel(k) : kind === "byCategory" ? categoryLabel(k) : k);
  const row = (kind: keyof typeof COHORT_TITLES, c: CohortRoi) => (
    <tr key={`${kind}-${c.key}`}>
      <td className={`${td} min-w-32 [overflow-wrap:anywhere]`}>{label(kind, c.key)}</td>
      <td className={`${td} tabular-nums`}>{n(c.articles)}</td>
      <td className={`${td} tabular-nums`}>{usd4(c.costUsd)}</td>
      <td className={`${td} tabular-nums`}>{n(c.clicks28)} <span className="block text-xs text-fg-subtle">per click: {costPerClickLabel(c.costPerClick28)}</span></td>
      <td className={`${td} tabular-nums`}>{n(c.clicks90)} <span className="block text-xs text-fg-subtle">per click: {costPerClickLabel(c.costPerClick90)}</span></td>
      <td className={`${td} tabular-nums`}>{c.conversions28 === null && c.conversions90 === null ? <span className="text-xs text-fg-subtle">no GA4 numbers</span> : `${n(c.conversions28)} / ${n(c.conversions90)}`}<span className="block text-xs text-fg-subtle">28 / 90 days</span></td>
      <td className={`${td} tabular-nums`}>{n(c.decaying)}</td>
    </tr>
  );
  return (
    <details className="rounded-xl border border-line bg-surface p-4" data-testid="roi-cohorts">
      <summary className="cursor-pointer text-sm font-semibold text-fg">
        Content ROI: {usd4(t.costUsd)} AI cost; per organic click in the first 28 days: {costPerClickLabel(t.costPerClick28)}
      </summary>
      <p className="mt-2 text-xs text-fg-subtle">
        AI cost is what LiteLLM priced on each article&rsquo;s flow runs (a floor). Cost per click divides it by Search Console clicks in the window, only for measured articles with a recorded cost and at least one click; otherwise it says why. Key events are GA4&rsquo;s (the events marked as key events in GA4); without GA4 they are not shown. Decaying counts articles the latest site analysis flagged for content decay.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <a href={cohortExportHref(q)} className={buttonClass("secondary", BUTTON)} download>
          Export cohorts CSV
        </a>
      </div>
      {/* A grouping with one cohort only repeats the totals above (as the by-source and by-category breakdowns). */}
      {(Object.keys(COHORT_TITLES) as (keyof typeof COHORT_TITLES)[]).filter((kind) => roi[kind].length > 1).map((kind) => (
        <div key={kind} className="mt-4">
          <h4 className="text-sm font-semibold text-fg">{COHORT_TITLES[kind]}</h4>
          <Table
            stack="grid"
            head={
              <tr>
                <th className={th}>Cohort</th>
                <th className={th}>Articles</th>
                <th className={th}>AI cost</th>
                <th className={th}>Clicks, 28 days</th>
                <th className={th}>Clicks, 90 days</th>
                <th className={th}>Key events</th>
                <th className={th}>Decaying</th>
              </tr>
            }
          >
            {roi[kind].map((c) => row(kind, c))}
          </Table>
        </div>
      ))}
    </details>
  );
}

/** Every number of a window: its hover title, and the lines a tap opens under the number (D-335: a phone has no hover). */
const windowParts = (w: OutcomeWindow) =>
  [`${dayLabel(w.start)} – ${dayLabel(w.end)}`, `${n(w.clicks)} clicks`, `${n(w.impressions)} impressions`, w.position !== null ? `position ${n(w.position, 1)}` : "", w.sessions !== null ? `${n(w.sessions)} sessions` : "", w.keyEvents ? `${n(w.keyEvents)} key events` : "", w.rankingKeywords ? `${n(w.rankingKeywords)} ranking queries` : ""].filter(Boolean);
const usd = (v: number) => `$${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const windowTitle = (w: OutcomeWindow) => windowParts(w).join(" · ");

function WindowCell({ row, k, metric, today }: { row: OutcomeRow; k: WindowKey; metric: ResultMetric; today: string }) {
  const s = windowStatus(row, k, today);
  if (s.state === "due") return <span className="block min-w-28 text-xs text-fg-subtle">Next measured on {dayLabel(s.on)}</span>;
  if (s.state === "waiting") return <span className="block min-w-28 text-xs text-fg-subtle" title="Measured once Search Console (and GA4, when connected) has synced this day.">Waiting for data through {dayLabel(s.through)}</span>;
  const w = row[k]!;
  const v = metricOf(w, metric);
  return (
    <details className="group">
      <summary className="inline-flex min-h-8 cursor-pointer list-none items-center whitespace-nowrap tabular-nums text-fg underline decoration-dotted underline-offset-4" title={windowTitle(w)}>
        {v === null ? <span className="text-fg-subtle">{metric === "sessions" ? "no GA4" : "—"}</span> : metric === "position" ? n(v, 1) : n(v)}
      </summary>
      <span className="mt-1 block min-w-36 space-y-0.5 text-xs text-fg-muted">
        {windowParts(w).map((part) => (
          <span key={part} className="block">{part}</span>
        ))}
      </span>
    </details>
  );
}

function SortHeader({ q, sort, label, keep, className = "" }: { q: ResultsQuery; sort: ResultSort; label: string; keep: Record<string, string>; className?: string }) {
  const active = q.sort === sort;
  const nextDir = active && q.dir === "desc" ? "asc" : "desc";
  return (
    <th className={`${th} ${className}`} aria-sort={active ? (q.dir === "asc" ? "ascending" : "descending") : "none"}>
      <Link className="inline-flex items-center gap-1 hover:text-fg" href={hrefOf(q, { sort, dir: nextDir }, keep)}>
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

/** How AI assistants cited the article (D-360): counts and who, and any citation lost, with the suggested check. */
function AiCitationLine({ c }: { c: ArticleCitations }) {
  const who = c.providers.map((p) => PROVIDER_LABEL[p]).join(", ");
  return (
    <span className="mt-1 block text-xs text-fg-muted">
      Cited by AI in {c.citedAnswers} of {c.answers} answers
      {who ? ` (${who})` : ""}
      {c.lastCitedOn ? `, last on ${dayLabel(c.lastCitedOn)}` : ""}.
      {c.lost.map((l) => (
        <span key={`${l.provider}-${l.prompt}`} className="block">
          <span className="mr-2 inline-block rounded-full bg-warning-soft px-2 py-0.5 font-medium text-warning">Check freshness</span>
          {PROVIDER_LABEL[l.provider]} stopped citing it for &ldquo;{l.prompt}&rdquo; after {dayLabel(l.lastCitedOn)}.
        </span>
      ))}
    </span>
  );
}

export type ResultsData = { q: ResultsQuery; view: Awaited<ReturnType<typeof resultsView>>; /** Topic coverage (D-359); absent where only the articles' results were loaded. */ coverage?: CoveragePage; coveragePage?: number };
/** The coverage pager's page from the address (1-based; anything else is page 1). */
const coveragePageOf = (raw: Raw) => {
  const p = Number(first(raw[COVERAGE_PAGE_KEY]));
  return Number.isInteger(p) && p > 1 && p <= 10_000 ? p : 1;
};
/** Loads the section's rows for the Calendar page's address. */
export async function loadResults(raw: Raw): Promise<ResultsData> {
  const q = resultsQueryOf(raw);
  const coveragePage = coveragePageOf(raw);
  const [view, coverage] = await Promise.all([resultsView(q), topicCoveragePage({ limit: COVERAGE_PAGE_SIZE, offset: (coveragePage - 1) * COVERAGE_PAGE_SIZE })]);
  return { q, view, coverage, coveragePage };
}

/**
 * Editorial → Calendar → Results (D-156, D-216; a section of the Calendar since D-313): what published calendar
 * articles achieved in Search Console and GA4 against the score their topic had, with headline figures, filters, a
 * predicted-against-measured chart, a sortable table with a metric switch, the breakdowns and the topic models. Every
 * number comes from lib/editorial/feedback.ts (resultsView); this only lays it out. Every button is one size (`BUTTON`),
 * and the by-source and by-category breakdowns stand one under the other at full width. `keep` is the Calendar's
 * other query keys.
 */
export function ResultsSection({ data, raw, timeZone: tz }: { data: ResultsData; raw: Raw; timeZone: string }) {
  const { q, view: v } = data;
  const keep: Record<string, string> = {};
  for (const [k, val] of Object.entries(raw)) {
    const one = first(val);
    if (one && !(Object.values(RESULTS_KEYS) as string[]).includes(k)) keep[k] = one;
  }
  const k = v.kpis;
  const filtered = Boolean(q.source || q.category || q.collection || q.period !== "all");
  const select = "min-h-9 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
  const points = v.rows.filter((r) => r.predicted !== null && r.d28).map((r) => ({ id: r.calendarId, title: r.title, predicted: r.predicted!, clicks: r.d28!.clicks }));

  return (
    <section id="results" aria-labelledby="results-h" className="mb-6 scroll-mt-24">
      <h2 id="results-h" className="text-base font-semibold text-fg">
        Results <span className="text-sm font-normal text-fg-muted">({v.total === 0 ? "no published calendar article yet" : `${n(v.total)} published, ${n(k.measured28)} measured at 28 days`})</span>
      </h2>
      <p className="mt-1 text-sm text-fg-muted">What each published calendar article achieved in Search Console and GA4 in its first 7 and 28 days and in days 29–56, against the score its topic had when it was selected. The topic model learns from these numbers.</p>
      <div className="mt-3 flex flex-wrap items-start gap-2">
        <Link href={calendarSettingsHref("topic-ranking")} className={buttonClass("secondary", BUTTON)}>
          Ranking settings
        </Link>
        {v.total > 0 && (
          <a href={exportHref(q)} className={buttonClass("secondary", BUTTON)} download>
            Export CSV
          </a>
        )}
        <ApiButton url="/api/admin/editorial/feedback/run" label="Measure and train now" size={BUTTON} confirm="Measure the calendar articles now and train the topic model? Nothing is changed or published." followHref />
      </div>
      <div className="mt-4">

      {v.total === 0 ? (
        <Empty>
          No calendar article has been published yet. Each published calendar article is measured for its first 7 and 28 days and for days 29–56, once Search Console has synced the last day of each window.
        </Empty>
      ) : (
        <div className="space-y-6">
          <Card className="!p-4">
            <form method="get" action="/admin/calendar#results" className="flex flex-wrap items-end gap-3" aria-label="Filter the results">
              {Object.entries(keep).map(([k2, val]) => <input key={k2} type="hidden" name={k2} value={val} />)}
              <input type="hidden" name={RESULTS_KEYS.metric} value={q.metric} />
              <input type="hidden" name={RESULTS_KEYS.sort} value={q.sort} />
              <input type="hidden" name={RESULTS_KEYS.dir} value={q.dir} />
              <label className="grid gap-1 text-xs font-medium text-fg-muted">
                Published
                <select name={RESULTS_KEYS.period} defaultValue={q.period} className={select}>
                  {RESULT_PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label className="grid max-w-full grid-cols-[minmax(0,1fr)] gap-1 text-xs font-medium text-fg-muted">
                Source
                <select name={RESULTS_KEYS.source} defaultValue={q.source} className={select}>
                  <option value="">Any source</option>
                  {v.options.sources.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
                </select>
              </label>
              <label className="grid max-w-full grid-cols-[minmax(0,1fr)] gap-1 text-xs font-medium text-fg-muted">
                Category
                <select name={RESULTS_KEYS.category} defaultValue={q.category} className={select}>
                  <option value="">Any category</option>
                  {v.options.categories.map((c) => <option key={c} value={c}>{categoryLabel(c)}</option>)}
                </select>
              </label>
              {v.options.collections.length > 1 && (
                <label className="grid gap-1 text-xs font-medium text-fg-muted">
                  Collection
                  <select name={RESULTS_KEYS.collection} defaultValue={q.collection} className={select}>
                    <option value="">Any</option>
                    {v.options.collections.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
              )}
              <button type="submit" className={buttonClass("primary", BUTTON)}>Apply</button>
              {filtered && <Link className={buttonClass("secondary", BUTTON)} href={hrefOf(q, { period: "all", source: "", category: "", collection: "" }, keep)}>Clear</Link>}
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
                <h3 className="text-base font-semibold text-fg">Predicted against measured</h3>
                <p className="mb-3 mt-1 text-sm text-fg-muted">The topic score each article had when it was selected, against its Search Console clicks in the first 28 days.</p>
                <ResultsScatter points={points} />
              </Card>

              <section aria-labelledby="articles-h" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id="articles-h" className="text-base font-semibold text-fg">
                    Articles ({v.rows.length})
                  </h3>
                  <nav aria-label="Metric shown in the window columns" className="flex flex-wrap gap-2">
                    {RESULT_METRICS.map((m) => (
                      <Link key={m.id} href={hrefOf(q, { metric: m.id }, keep)} aria-current={q.metric === m.id ? "true" : undefined} className={buttonClass(q.metric === m.id ? "primary" : "secondary", BUTTON)}>
                        {m.label}
                      </Link>
                    ))}
                  </nav>
                </div>
                <PhoneSort
                  name={RESULTS_KEYS.sort}
                  current={q.sort}
                  options={[["published", "Published"], ["title", "Article"], ["predicted", "Predicted"], ...WINDOWS.map((w) => [w.key, w.label] as const)]}
                  keep={[...new URLSearchParams(hrefOf(q, {}, keep).split("#")[0]!.split("?")[1] ?? "").entries()]}
                  className=""
                />
                <Table
                  stack="grid"
                  head={
                    <tr>
                      <SortHeader q={q} keep={keep} sort="title" label="Article" />
                      <SortHeader q={q} keep={keep} sort="published" label="Published" />
                      <SortHeader q={q} keep={keep} sort="predicted" label="Predicted" />
                      {WINDOWS.map((w) => <SortHeader key={w.key} q={q} keep={keep} sort={w.key} label={w.label} />)}
                      <th className={th}>Return</th>
                    </tr>
                  }
                >
                  {v.rows.map((r) => (
                    <tr key={r.calendarId} id={`result-${r.calendarId}`} className="scroll-mt-24 target:bg-accent-soft">
                      <td className={`${td} sm:min-w-64 [overflow-wrap:anywhere]`}>
                        {r.path ? (
                          <Link className="font-medium text-fg underline" href={r.path}>
                            {r.title}
                          </Link>
                        ) : (
                          <span className="font-medium text-fg">{r.title}</span>
                        )}
                        <span className="block text-xs text-fg-subtle">{[...(r.sourceKinds.length ? r.sourceKinds : [r.source ?? "unknown"]).map(sourceLabel), r.category, r.collection].filter(Boolean).join(" · ")}</span>
                        <span className="mt-1 flex flex-wrap gap-x-3 text-xs">
                          <Link className="link" href={calendarItemHref(r.calendarId)}>Calendar item</Link>
                          {r.candidateId && <Link className="link" href={`/admin/calendar?status=all&q=${encodeURIComponent(r.title)}`}>Topic</Link>}
                          {r.postId && <Link className="link" href={`/admin/posts/${r.postId}`}>Edit</Link>}
                        </span>
                        {v.actions[r.calendarId] && (() => {
                          const a = v.actions[r.calendarId]!;
                          // D-370: the suggestion opens the article's Calendar item, which shows its report and links on to where to act.
                          return (
                            <span className="mt-2 block text-xs text-fg-muted">
                              <span className="mr-2 inline-block rounded-full bg-accent-soft px-2 py-0.5 font-medium text-accent-text">Suggested: {a.label}</span>
                              {a.reason}{" "}
                              <Link className="link" href={calendarItemHref(r.calendarId)}>
                                Act on it in the Calendar item
                              </Link>
                            </span>
                          );
                        })()}
                        {v.aiCitations[r.calendarId] && <AiCitationLine c={v.aiCitations[r.calendarId]!} />}
                        {r.cost.runs > 0 && (
                          <span className="mt-1 block text-xs text-fg-subtle" title="Model spend LiteLLM priced on every flow run in this item’s lineage, failed runs and retried attempts included; site-wide jobs are not counted. The item’s AI cost section has the breakdown.">
                            AI cost {usd(r.cost.generationUsd)} to write{r.cost.refreshUsd > 0 ? `, ${usd(r.cost.refreshUsd)} on refreshes` : ""}
                          </span>
                        )}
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
                      <td className={td}>
                        <RoiCell roi={v.roi.byArticle[r.calendarId]} />
                      </td>
                    </tr>
                  ))}
                </Table>
                <p className="text-xs text-fg-subtle">Tap or click a number for the whole window: its dates, clicks, impressions, position, sessions, key events and ranking queries. A suggested action shows once an article has enough Search Console data; it changes nothing until you act. Return is the article&rsquo;s AI cost, its cost per organic click (only once it has clicks), its GA4 key events and whether the site analysis found content decay. The CSV export has every number.</p>
              </section>

              {(v.bySource.length > 1 || v.byCategory.length > 1) && (
                <div className="grid grid-cols-1 gap-4">
                  {v.bySource.length > 1 && <Breakdown title="By source" groups={v.bySource} label={sourceLabel} />}
                  {v.byCategory.length > 1 && <Breakdown title="By category" groups={v.byCategory} label={categoryLabel} />}
                </div>
              )}
            </>
          )}

          {v.rows.length > 0 && <RoiCohorts roi={v.roi} q={q} />}

          {/* KAN-159 (D-394): the period's AI cost by flow, model, crew agent, item and topic, failed work and drift against LiteLLM. */}
          <details className="rounded-xl border border-line bg-surface p-4">
            <summary className="cursor-pointer text-sm font-semibold text-fg">AI cost: {money(v.cost.totalUsd)}{v.cost.failedUsd > 0 ? `, ${money(v.cost.failedUsd)} on failed work` : ""}</summary>
            <CostOverviewDetails cost={v.cost} tz={tz} />
          </details>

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
      </div>
      {data.coverage && (
        <div className="mt-6">
          <TopicCoverageCard data={data.coverage} page={data.coveragePage ?? 1} keep={keep} />
        </div>
      )}
    </section>
  );
}
