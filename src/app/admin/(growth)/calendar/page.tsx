import { sql } from "drizzle-orm";
import Link from "next/link";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { AdminHeader, Card } from "@/components/admin/ui";
import { CalendarActions, type LinkablePostOption } from "@/components/seo/CalendarActions";
import { CalendarBulkBar } from "@/components/seo/CalendarBulkBar";
import { CalendarDayAddButton, CalendarGridChip } from "@/components/seo/CalendarGridControls";
import { CalendarItemCard, DRAFT_LABEL } from "@/components/seo/CalendarItemCard";
import { CalendarItemFields, type CalendarBrief } from "@/components/seo/CalendarItemFields";
import { CalendarWritingPoller } from "@/components/seo/CalendarWritingPoller";
import { NewCalendarItem } from "@/components/seo/NewCalendarItem";
import { AutomationBanner } from "@/components/editorial/AutomationBanner";
import { CalendarViews, calendarSettingsHref, type CalendarPhaseTab } from "@/components/editorial/CalendarViews";
import { Empty, fmtInt, Section } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import { getCategories } from "@/lib/categories";
import { istToday, listCalendar, listLinkablePosts, monthRange, PHASES, weekStartOf, type CalendarItem, type EvidenceItem } from "@/lib/seo-intel/calendar";
import { findSimilarTitles } from "@/lib/seo-intel/editorial";
import { addDays } from "@/lib/seo-intel/sqlutil";
import { FAILED_STATES, STATE_LABELS, type PipelineState } from "@/lib/editorial/pipeline";
import { getEditorialSettings } from "@/lib/editorial/settings";

export const metadata = { title: "Editorial calendar" };

const SOURCE_LABEL: Record<CalendarItem["source"], string> = {
  measured: "Search Console",
  ml: "ML query clusters",
  analytics: "Google Analytics",
  x: "X topic spikes",
  ai: "AI (reader questions, Promotion)",
  news: "News desk",
  discovery: "Topic discovery",
  editorial: "Editorial idea",
  manual: "Added by hand",
};
const SORTS = { date: "Date", priority: "Priority", title: "Title", newest: "Newest" } as const;
type Sort = keyof typeof SORTS;

const GRID_CHIP = {
  scheduled: "bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-100",
  planned: "border border-dashed border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100",
  writing: "bg-violet-100 text-violet-900 dark:bg-violet-500/20 dark:text-violet-100",
  attention: "border border-red-400 bg-red-50 text-red-900 dark:border-red-500/50 dark:bg-red-500/15 dark:text-red-100",
  published: "bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-100",
} as const;

function gridChipClass(i: CalendarItem): string {
  if (i.phase === "published") return GRID_CHIP.published;
  if (i.overdue || i.draft === "failed") return GRID_CHIP.attention;
  if (i.draft === "writing") return GRID_CHIP.writing;
  if (i.draft === "scheduled") return GRID_CHIP.scheduled;
  return GRID_CHIP.planned;
}

/** The ?phase= value for a phase filter: Scheduled (the landing tab) needs none, every phase ("") is "all". */
const phaseParam = (phase: string) => (phase === "scheduled" ? "" : phase || "all");

const EMPTY_TAB: Record<string, string> = {
  scheduled: "No item has a date yet. Give an unscheduled item a date with Schedule, or add one below.",
  unscheduled: "Every item has a date.",
  published: "No calendar item is published yet.",
};

/** "past": dated items whose date has passed while their post is not scheduled (System status links here). */
const DUE = { past: "Past their date" } as const;
type Filters = { phase: string; source: string; category: string; cluster: string; draft: string; due: string; q: string; sort: Sort };

function readFilters(sp: Record<string, string | undefined>): Filters {
  const pick = (v: string | undefined, allowed: readonly string[]) => (v && allowed.includes(v) ? v : "");
  return {
    // Scheduled is the landing tab; "" (shown as ?phase=all) is every phase.
    phase: sp.phase === "all" ? "" : pick(sp.phase, PHASES) || "scheduled",
    source: pick(sp.source, Object.keys(SOURCE_LABEL)),
    category: (sp.category ?? "").slice(0, 60),
    cluster: (sp.cluster ?? "").slice(0, 200),
    draft: pick(sp.draft, Object.keys(DRAFT_LABEL)),
    due: pick(sp.due, Object.keys(DUE)),
    q: (sp.q ?? "").trim().slice(0, 100),
    sort: (pick(sp.sort, Object.keys(SORTS)) || "date") as Sort,
  };
}

function applyFilters(items: CalendarItem[], f: Filters, withPhase = true) {
  const q = f.q.toLowerCase();
  return items.filter(
    (i) =>
      (!withPhase || !f.phase || i.phase === f.phase) &&
      (!f.source || i.source === f.source) &&
      (!f.category || i.category === f.category) &&
      (!f.cluster || i.cluster === f.cluster) &&
      (!f.draft || i.draft === f.draft) &&
      (!f.due || i.overdue) &&
      (!q || `${i.title} ${i.cluster ?? ""} ${i.category ?? ""}`.toLowerCase().includes(q)),
  );
}

function sortItems(items: CalendarItem[], sort: Sort) {
  const by: Record<Sort, (a: CalendarItem, b: CalendarItem) => number> = {
    date: (a, b) => (a.calendarDate ?? "9999").localeCompare(b.calendarDate ?? "9999") || (a.calendarTime ?? "").localeCompare(b.calendarTime ?? "") || b.priorityScore - a.priorityScore,
    priority: (a, b) => b.priorityScore - a.priorityScore,
    title: (a, b) => a.title.localeCompare(b.title),
    newest: (a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
  };
  return [...items].sort(by[sort]);
}

/** Compact proof badges built from stored evidence (impressions, GA4 sessions, X spikes, Ask counts, Promotion score). */
function evidenceBadgesOf(evidence: EvidenceItem[]): string[] {
  const out: string[] = [];
  for (const e of evidence) {
    const v = typeof e.value === "number" ? e.value : null;
    if (e.metric === "impressions" && v !== null) out.push(`${fmtInt(v)} impr${e.period ? ` · ${e.period}` : ""}`);
    else if (e.metric === "engaged_sessions" && v !== null) out.push(`${fmtInt(v)} engaged${e.period ? ` · ${e.period}` : ""}`);
    else if (e.metric === "x_spike_ratio" && v !== null) out.push(`${v}× X spike`);
    else if (e.metric === "x_posts" && v !== null && !evidence.some((x) => x.metric === "x_spike_ratio")) out.push(`${fmtInt(v)} X posts`);
    else if (e.metric === "reader_questions" && v !== null) out.push(`${fmtInt(v)} reader ask${v === 1 ? "" : "s"}`);
    else if (e.metric === "promotion_score" && v !== null) out.push(`Promo ${v}/100`);
    else if (e.metric === "news_score" && v !== null) out.push(`News ${v}/100`);
    else if (e.metric === "news_sources" && v !== null) out.push(`${fmtInt(v)} source${v === 1 ? "" : "s"}`);
    if (out.length >= 2) break;
  }
  return out;
}

/** Why a dated item's post is not scheduled yet (the stored note, or what its draft state means). */
function pendingNote(i: CalendarItem): string | null {
  if (i.phase !== "scheduled" || i.draft === "scheduled") return null;
  if (i.draft === "ready" && i.scheduleNote) return i.overdue ? `Its date (${i.targetDate}) has passed. ${i.scheduleNote}` : i.scheduleNote;
  // What happens to a ready draft is the publishing policy's (D-148): the pipeline note says what it waits for.
  const why: Record<string, string> = {
    none: "Planned for this date, but there is no draft yet. Generate it.",
    outline: "Planned for this date, but the draft is only an outline. Generate it.",
    writing: "Planned for this date. The SEO agent is writing the draft; its cover image follows.",
    failed: "Planned for this date, but the draft failed. Generate it again or regenerate with comments.",
    ready: i.pipelineNote ?? "Planned for this date. Review it, regenerate with comments if needed, or press Schedule to publish it then.",
  };
  const note = why[i.draft] ?? null;
  return note && i.overdue ? `Its date (${i.targetDate}) has passed: choose a new date below, or delete the item. ${note}` : note;
}

/** An entry planned from a ranked topic (D-151): why it was chosen, its keywords, opportunity and research sources. */
function TopicPanel({ brief }: { brief: Record<string, unknown> }) {
  const topic = brief.topic as { score?: number | null; method?: string | null; explanation?: string | null; planned?: string } | undefined;
  if (!topic) return null;
  const secondary = Array.isArray(brief.secondaryKeywords) ? (brief.secondaryKeywords as string[]) : [];
  const sources = Array.isArray(brief.sources) ? (brief.sources as { title?: string; url: string }[]) : [];
  return (
    <div className="mt-3 rounded-md border border-line bg-surface-muted px-3 py-2 text-sm text-fg-muted">
      <p className="font-medium text-fg">
        From topic discovery{typeof topic.score === "number" ? `: score ${Math.round(topic.score * 100)}%` : ""}
        {topic.method && topic.method !== "weights" ? ` (${topic.method})` : ""}
        {topic.planned === "fallback" ? " · planned without the planning crew" : ""}
      </p>
      {topic.explanation && <p className="mt-1">{topic.explanation}</p>}
      {typeof brief.primaryKeyword === "string" && brief.primaryKeyword && (
        <p className="mt-1">
          Primary keyword: <span className="text-fg">{brief.primaryKeyword}</span>
          {secondary.length > 0 && <> · secondary: {secondary.join(", ")}</>}
        </p>
      )}
      {typeof brief.seoOpportunity === "string" && brief.seoOpportunity && <p className="mt-1">Opportunity: {brief.seoOpportunity}</p>}
      {sources.length > 0 && (
        <p className="mt-1">
          Sources:{" "}
          {sources.slice(0, 5).map((src, i) => (
            <span key={src.url}>
              {i ? ", " : ""}
              <a className="link" href={src.url} target="_blank" rel="noopener noreferrer">
                {src.title || new URL(src.url).hostname}
              </a>
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** The pipeline stage pill (D-148): failures stand out; published and planned items need no extra pill. */
function stageOf(i: CalendarItem): { label: string; tone: "fail" | "info"; note: string | null } | null {
  const state = i.pipelineState as PipelineState;
  if (!(state in STATE_LABELS) || state === "published" || state === "calendar_created" || state === "cancelled") return null;
  const failed = FAILED_STATES.has(state);
  return { label: STATE_LABELS[state], tone: failed ? "fail" : "info", note: failed ? (i.pipelineNote ?? i.lastPublishError) : i.pipelineNote };
}

const ist = (iso: string) =>
  `${new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} IST`;

const when = (i: CalendarItem) => {
  if (i.phase === "published" && i.publishedAt) return `published ${i.calendarDate ?? i.publishedAt.slice(0, 10)}`;
  if (i.calendarDate) return `${i.calendarDate}${i.calendarTime ? ` ${i.calendarTime}` : ""} IST${i.overdue ? " · date passed" : ""}`;
  return null;
};

type CategoryOption = { slug: string; label: string };
type PublishedRef = { id: string; title: string; path: string | null };

function ItemCard({
  item,
  owners,
  categories,
  linkablePosts,
  similarPosts,
  today,
  open,
}: {
  item: CalendarItem;
  owners: { id: string; name: string }[];
  categories: CategoryOption[];
  linkablePosts: LinkablePostOption[];
  similarPosts: PublishedRef[];
  today: string;
  open: boolean;
}) {
  const brief = item.brief as CalendarBrief & {
    internalLinks?: { title: string; path: string }[];
    reviewComments?: { text: string; at?: string; by?: string }[];
  };
  const catLabel = categories.find((c) => c.slug === item.category)?.label ?? item.category;
  const keyword = typeof brief.primaryKeyword === "string" ? brief.primaryKeyword.trim() : "";
  const meta = [SOURCE_LABEL[item.source], `${item.priorityBand} priority`, catLabel, keyword && `keyword “${keyword}”`].filter(Boolean).join(" · ");
  const blockingFlags = item.flagDetails.filter((f) => f.severity === "error");

  return (
    <CalendarItemCard
      id={item.id}
      title={item.title}
      phase={item.phase}
      draft={item.draft}
      postId={item.postId}
      postPath={item.postPath}
      meta={meta}
      when={when(item)}
      overdue={item.overdue}
      evidenceBadges={evidenceBadgesOf(item.evidence)}
      similarPosts={similarPosts}
      stage={stageOf(item)}
      defaultOpen={open}
    >
      <CalendarItemFields
        id={item.id}
        title={item.title}
        cluster={item.cluster}
        category={item.category}
        ownerId={item.ownerId}
        owners={owners}
        categories={categories}
        brief={brief}
        published={item.phase === "published"}
      />
      {keyword && (
        <p className="mt-3 text-sm text-fg-muted">
          Target keyword: <Link className="link" href={`/admin/keywords?q=${encodeURIComponent(keyword)}`}>{keyword}</Link> (how it does in search, in Keywords)
        </p>
      )}
      {brief.internalLinks?.length ? <p className="mt-3 text-sm text-fg-muted">Link to: {brief.internalLinks.map((l) => l.title).join("; ")}</p> : null}
      {item.phase !== "published" && similarPosts.length > 0 && (
        <div className="mt-3 rounded-md border border-amber-300/80 bg-amber-50/70 px-3 py-2 text-xs text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          <span className="font-medium">Possible overlap with published article(s):</span>{" "}
          {similarPosts.map((p, idx) => (
            <span key={p.id}>
              {idx > 0 && ", "}
              {p.path ? (
                <Link className="underline" href={p.path} target="_blank" rel="noopener">{p.title}</Link>
              ) : (
                p.title
              )}
            </span>
          ))}
          . Differentiate the angle or update the existing article instead.
        </div>
      )}
      {item.postId && (
        <p className="mt-3 text-sm text-fg-muted">
          Post: <Link className="link" href={`/admin/posts/${item.postId}`}>{item.postTitle ?? item.postId}</Link> ({item.postStatus})
          {item.postScheduledFor && <> · publishes {ist(item.postScheduledFor)}</>}
          {item.phase === "published" && (
            <>
              {" · "}clicks since publish (Search Console): {fmtInt(item.clicksSincePublish)}
              {item.ga4Engaged28d !== null && <> · engaged sessions (GA4 28d): {fmtInt(item.ga4Engaged28d)}</>}
            </>
          )}
        </p>
      )}
      <TopicPanel brief={item.brief} />
      {pendingNote(item) && (
        <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          {pendingNote(item)}
        </p>
      )}
      {item.draft === "failed" && item.agentFailure && <p className="mt-2 text-sm text-red-700 dark:text-red-300">Last attempt failed: {item.agentFailure}</p>}
      {(item.flagErrors > 0 || item.flagWarnings > 0) && item.draft !== "published" && (
        <div className="mt-2 rounded-md border border-line bg-surface-muted px-3 py-2 text-xs text-fg-muted">
          <p className="font-medium text-fg">
            Fact-check notes from the SEO agent: {item.flagErrors} error(s), {item.flagWarnings} warning(s)
          </p>
          {blockingFlags.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-red-700 dark:text-red-300">
              {blockingFlags.slice(0, 5).map((fl, idx) => (
                <li key={idx}>{fl.message}</li>
              ))}
              {blockingFlags.length > 5 && <li>+{blockingFlags.length - 5} more error(s) in the post editor</li>}
            </ul>
          )}
        </div>
      )}
      <CalendarActions
        item={{
          id: item.id,
          draft: item.draft,
          postId: item.postId,
          postPath: item.postPath,
          targetDate: item.targetDate,
          targetTime: item.targetTime,
          agentRunStep: item.agentRunStep,
          agentStartedAt: item.agentStartedAt,
          reviewComments: Array.isArray(brief.reviewComments) ? brief.reviewComments : [],
        }}
        linkablePosts={linkablePosts}
        today={today}
      />
    </CalendarItemCard>
  );
}

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const f = readFilters(sp);
  const today = istToday();
  const currentMonth = today.slice(0, 7);
  const currentWeek = weekStartOf(today);
  // Month (default), week or one day (D-164: a day's items in one column, opened from a day's number or the Day link).
  const view = sp.view === "week" ? "week" : sp.view === "day" ? "day" : "month";
  const { from, to, month } = monthRange(sp.month);
  const weekStart = sp.week && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? weekStartOf(sp.week) : currentWeek;
  const day = sp.day && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : today;
  const range = view === "week" ? { from: weekStart, to: addDays(weekStart, 6) } : view === "day" ? { from: day, to: day } : { from, to };

  const db = await getDb();
  const [cal, owners, cmsCategories, linkablePosts, publishedPosts, automation] = await Promise.all([
    listCalendar(range),
    db.execute(sql`select id, coalesce(nullif(name, ''), email) as name from "user" where role in ('admin', 'author') order by name`).then((r) => rowsOf<{ id: string; name: string }>(r)),
    getCategories(),
    listLinkablePosts(),
    db.execute(sql`select id, title, '/' || collection || '/' || slug as path from post where status = 'published' and deleted_at is null and collection = 'blog'`).then((r) => rowsOf<PublishedRef>(r)),
    getEditorialSettings(),
  ]);

  const categoryOptions: CategoryOption[] = cmsCategories.map((c) => ({ slug: c.slug, label: c.label }));
  const matching = applyFilters(cal.all, f, false);
  const counts = { all: matching.length, ...Object.fromEntries(PHASES.map((p) => [p, matching.filter((i) => i.phase === p).length])) } as Record<string, number>;
  const shown = sortItems(applyFilters(cal.all, f), f.sort);
  const categories = [...new Set([...categoryOptions.map((c) => c.slug), ...cal.all.map((i) => i.category).filter((c): c is string => !!c)])].sort();
  const clusters = [...new Set(cal.all.map((i) => i.cluster).filter((c): c is string => !!c))].sort();

  const days: string[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) days.push(d);
  const lead = view === "month" ? (new Date(`${range.from}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;
  const prevMonth = monthRange(addDays(from, -1).slice(0, 7)).month;
  const nextMonth = monthRange(addDays(to, 1).slice(0, 7)).month;
  const byDay = new Map<string, CalendarItem[]>();
  for (const i of applyFilters(cal.scheduled, f)) {
    if (!i.calendarDate) continue;
    byDay.set(i.calendarDate, [...(byDay.get(i.calendarDate) ?? []), i]);
  }

  // Cadence summary across this week (IST).
  const weekEnd = addDays(currentWeek, 6);
  const scheduledThisWeek = cal.all.filter((i) => i.draft === "scheduled" && i.calendarDate && i.calendarDate >= currentWeek && i.calendarDate <= weekEnd).length;
  const readyToSchedule = cal.all.filter((i) => i.draft === "ready").length;
  const pastDue = cal.all.filter((i) => i.overdue).length;
  const writingItems = cal.all
    .filter((i) => i.draft === "writing")
    .map((i) => ({ id: i.id, title: i.title, step: i.agentRunStep, startedAt: i.agentStartedAt }));

  const keep = (over: Record<string, string>) => {
    const q = new URLSearchParams();
    for (const [k, raw] of Object.entries({ view, ...(sp.month ? { month: sp.month } : {}), ...(sp.week ? { week: sp.week } : {}), ...(sp.day ? { day: sp.day } : {}), ...f, ...over })) {
      const v = k === "phase" ? phaseParam(raw) : raw;
      if (v && !(k === "sort" && v === "date")) q.set(k, v);
    }
    return `?${q.toString()}`;
  };
  const phaseHrefs = Object.fromEntries((["", ...PHASES] as const).map((p) => [p || "all", keep({ phase: p })]));
  const phaseCounts = Object.fromEntries((["", ...PHASES] as const).map((p) => [p || "all", counts[p || "all"]]));
  const filtered = !!(f.source || f.category || f.cluster || f.draft || f.due || f.q);
  const select = "min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";

  return (
    <>
      <AdminHeader
        title="Editorial calendar"
        description="Plan blog and news items. The SEO agent writes each draft (new_article_flow) and its cover (image_generation_flow); you can regenerate a draft with your comments. What is published, and when, follows your publishing policy."
        actions={<Link href={calendarSettingsHref("editorial-publishing")} className={buttonClass("secondary")}>Settings</Link>}
      />
      <CalendarViews current={(f.phase || "all") as CalendarPhaseTab} hrefs={phaseHrefs} counts={phaseCounts} />
      <AutomationBanner settings={automation} failed={cal.all.filter((i) => FAILED_STATES.has(i.pipelineState as PipelineState)).length} settingsHref={calendarSettingsHref("editorial-publishing")} />

      <CalendarWritingPoller items={writingItems} />

      {pastDue > 0 && !f.due && (
        <p role="status" className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
          {pastDue} item(s) are past their date and not scheduled. <Link className="font-medium underline" href={keep({ due: "past", phase: "" })}>Show them</Link> to choose a new date, finish the draft or delete the idea.
        </p>
      )}

      {cal.truncated && (
        <p role="status" className="mb-4 rounded-md border border-line bg-surface-muted px-3 py-2 text-xs text-fg-muted">
          Showing the latest published history alongside all active items. Use filters or search to narrow down older entries.
        </p>
      )}

      <Card className="mb-6 !p-4">
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter the calendar">
          <input type="hidden" name="view" value={view} />
          {sp.month && <input type="hidden" name="month" value={sp.month} />}
          {sp.week && <input type="hidden" name="week" value={sp.week} />}
          {sp.day && <input type="hidden" name="day" value={sp.day} />}
          {phaseParam(f.phase) && <input type="hidden" name="phase" value={phaseParam(f.phase)} />}
          <label className="grid min-w-48 flex-1 gap-1 text-xs font-medium text-fg-muted">
            Search
            <input type="search" name="q" defaultValue={f.q} placeholder="Title, cluster or category" className={select} />
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Source
            <select name="source" defaultValue={f.source} className={select}>
              <option value="">Any source</option>
              {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Draft
            <select name="draft" defaultValue={f.draft} className={select}>
              <option value="">Any draft state</option>
              {Object.entries(DRAFT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Date
            <select name="due" defaultValue={f.due} className={select}>
              <option value="">Any date</option>
              {Object.entries(DUE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="grid max-w-full grid-cols-[minmax(0,1fr)] gap-1 text-xs font-medium text-fg-muted">
            Category
            {/* A long category name must not widen the page on a phone. */}
            <select name="category" defaultValue={f.category} className={`${select} max-w-full`}>
              <option value="">Any category</option>
              {categories.map((c) => {
                const lbl = categoryOptions.find((o) => o.slug === c)?.label;
                return <option key={c} value={c}>{lbl ? `${lbl} (${c})` : c}</option>;
              })}
            </select>
          </label>
          {clusters.length > 0 && (
            <label className="grid gap-1 text-xs font-medium text-fg-muted">
              Cluster
              <select name="cluster" defaultValue={f.cluster} className={`${select} max-w-48`}>
                <option value="">Any cluster</option>
                {clusters.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          )}
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Sort
            <select name="sort" defaultValue={f.sort} className={select}>
              {Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <button type="submit" className={buttonClass("primary", "sm")}>Apply</button>
          {(filtered || f.sort !== "date") && <Link className={buttonClass("ghost", "sm")} href={keep({ source: "", category: "", cluster: "", draft: "", due: "", q: "", sort: "date" })}>Clear</Link>}
        </form>
      </Card>

      {/* Unscheduled items have no date, so the Unscheduled tab has no month or week grid. */}
      {f.phase !== "unscheduled" && (
      <Section title={view === "month" ? `Calendar · ${month}` : view === "day" ? `Calendar · ${day}` : `Calendar · ${range.from} – ${range.to}`}>
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
          <span><strong className="font-semibold text-fg tabular-nums">{scheduledThisWeek}</strong> scheduled this week</span>
          <span>·</span>
          <span>
            <Link className="hover:underline" href={keep({ draft: "ready", phase: "" })}>
              <strong className="font-semibold text-fg tabular-nums">{readyToSchedule}</strong> draft{readyToSchedule === 1 ? "" : "s"} ready to schedule
            </Link>
          </span>
          {pastDue > 0 && (
            <>
              <span>·</span>
              <span>
                <Link className="font-medium text-amber-800 hover:underline dark:text-amber-200" href={keep({ due: "past", phase: "" })}>
                  {pastDue} overdue
                </Link>
              </span>
            </>
          )}
        </div>

        <nav aria-label="Calendar view" className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <Link href={keep({ view: "month" })} aria-current={view === "month" ? "true" : undefined} className={view === "month" ? "font-semibold" : "link"}>Month</Link>
          <Link href={keep({ view: "week" })} aria-current={view === "week" ? "true" : undefined} className={view === "week" ? "font-semibold" : "link"}>Week</Link>
          <Link href={keep({ view: "day" })} aria-current={view === "day" ? "true" : undefined} className={view === "day" ? "font-semibold" : "link"}>Day</Link>
          <span className="text-fg-subtle" aria-hidden="true">|</span>
          {view === "day" ? (
            <>
              <Link className="link" href={keep({ day: addDays(day, -1) })}>← previous</Link>
              <span className="font-semibold">{day}</span>
              <Link className="link" href={keep({ day: addDays(day, 1) })}>next →</Link>
              {day !== today && <Link className={buttonClass("ghost", "sm")} href={keep({ day: today })}>Today</Link>}
            </>
          ) : view === "month" ? (
            <>
              <Link className="link" href={keep({ month: prevMonth })}>← {prevMonth}</Link>
              <span className="font-semibold">{month}</span>
              <Link className="link" href={keep({ month: nextMonth })}>{nextMonth} →</Link>
              {month !== currentMonth && <Link className={buttonClass("ghost", "sm")} href={keep({ month: currentMonth })}>Today</Link>}
            </>
          ) : (
            <>
              <Link className="link" href={keep({ week: addDays(weekStart, -7) })}>← previous</Link>
              <span className="font-semibold">{range.from} – {range.to}</span>
              <Link className="link" href={keep({ week: addDays(weekStart, 7) })}>next →</Link>
              {weekStart !== currentWeek && <Link className={buttonClass("ghost", "sm")} href={keep({ week: currentWeek })}>Today</Link>}
            </>
          )}
          <span className="ml-auto flex flex-wrap items-center gap-1.5 text-xs text-fg-subtle">
            <span className={`rounded px-1.5 py-0.5 ${GRID_CHIP.scheduled}`}>Post scheduled</span>
            <span className={`rounded px-1.5 py-0.5 ${GRID_CHIP.planned}`}>Planned</span>
            <span className={`rounded px-1.5 py-0.5 ${GRID_CHIP.writing}`}>Writing</span>
            <span className={`rounded px-1.5 py-0.5 ${GRID_CHIP.attention}`}>Needs attention</span>
            <span className={`rounded px-1.5 py-0.5 ${GRID_CHIP.published}`}>Published</span>
          </span>
        </nav>

        {view !== "day" && (
          <div className="hidden grid-cols-7 gap-1 text-xs font-semibold text-fg-subtle sm:grid">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="px-1">{d}</div>)}
          </div>
        )}
        <ol className={view === "day" ? "grid gap-1" : "grid gap-1 sm:grid-cols-7"}>
          {Array.from({ length: lead }, (_, i) => <li key={`lead-${i}`} className="hidden sm:block" aria-hidden="true" />)}
          {days.map((d) => {
            const dayItems = byDay.get(d) ?? [];
            const isToday = d === today;
            const stacked = dayItems.filter((i) => i.phase !== "published").length >= 2;
            return (
              <li
                key={d}
                className={`min-h-20 rounded-md border p-1 ${
                  isToday
                    ? "border-accent bg-surface ring-1 ring-accent/30"
                    : dayItems.length
                      ? "border-line-strong bg-surface"
                      : "border-line bg-surface-muted"
                } ${dayItems.length || isToday || view === "day" ? "" : "hidden sm:block"}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <p className={`text-xs ${isToday ? "font-semibold text-accent" : "text-fg-subtle"}`}>
                    {view === "day" ? (
                      d
                    ) : (
                      <Link href={keep({ view: "day", day: d })} className="hover:underline" title={`Open ${d} in the day view`}>
                        {d.slice(8)}
                        <span className="sm:hidden"> {d}</span>
                      </Link>
                    )}
                    {isToday && <span className="ml-1 rounded bg-accent/10 px-1 text-[10px]">Today</span>}
                    {stacked && <span className="ml-1 text-[10px] text-amber-700 dark:text-amber-300" title="Multiple posts planned on the same day">2+</span>}
                  </p>
                  {d >= today && <CalendarDayAddButton date={d} />}
                </div>
                <ul className="mt-1 space-y-1">
                  {dayItems.map((i) => (
                    <li key={i.id}>
                      <CalendarGridChip
                        id={i.id}
                        title={i.title}
                        time={i.calendarTime}
                        tooltip={`${i.calendarTime ? `${i.calendarTime} IST · ` : ""}${i.title} · ${DRAFT_LABEL[i.draft]}${i.overdue ? " · Past due" : ""}`}
                        className={gridChipClass(i)}
                      />
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ol>
      </Section>
      )}

      <Section title={`${f.phase ? f.phase[0]!.toUpperCase() + f.phase.slice(1) : "All"} items (${shown.length})`} description={`${f.phase === "unscheduled" ? "Expand an item" : "Click a calendar chip or expand an item"} to edit its brief, generate or improve its draft, and schedule it.`}>
        <CalendarBulkBar
          visibleIds={shown.map((i) => i.id)}
          categories={categoryOptions.map((c) => ({ value: c.slug, label: c.label }))}
          owners={owners.map((o) => ({ value: o.id, label: o.name }))}
        />
        {shown.length ? (
          <div className="space-y-3">
            {shown.map((i) => (
              <ItemCard
                key={i.id}
                item={i}
                owners={owners}
                categories={categoryOptions}
                linkablePosts={linkablePosts}
                similarPosts={i.phase === "published" ? [] : findSimilarTitles(i.title, publishedPosts.filter((p) => p.id !== i.postId))}
                today={today}
                open={shown.length === 1}
              />
            ))}
          </div>
        ) : (
          <Empty>{filtered ? "No item matches these filters." : EMPTY_TAB[f.phase] ?? "The calendar is empty. Add an idea below."}</Empty>
        )}
      </Section>

      <Section title="Add an item">
        <Card>
          {/* ?keyword= comes from Keywords → Plan in calendar: the form starts with it as the target keyword. */}
          <NewCalendarItem categories={categoryOptions} today={today} keyword={(sp.keyword ?? "").trim().slice(0, 120)} />
        </Card>
      </Section>
    </>
  );
}
