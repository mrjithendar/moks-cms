import { sql } from "drizzle-orm";
import Link from "next/link";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { AdminHeader, Card } from "@/components/admin/ui";
import { CalendarActions, type LinkablePostOption } from "@/components/seo/CalendarActions";
import { CalendarBulkBar } from "@/components/seo/CalendarBulkBar";
import { ConnectedCalendarSummary } from "@/components/calendars/ConnectedCalendarSummary";
import { CalendarItemCard, DRAFT_LABEL } from "@/components/seo/CalendarItemCard";
import { CalendarItemFields, type CalendarBrief } from "@/components/seo/CalendarItemFields";
import { CalendarWritingPoller } from "@/components/seo/CalendarWritingPoller";
import { NewCalendarItem } from "@/components/seo/NewCalendarItem";
import { AutomationOverview } from "@/components/editorial/AutomationOverview";
import { NeedsAttention } from "@/components/editorial/NeedsAttention";
import { QuickActions, ThisWeek } from "@/components/editorial/ThisWeek";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { Empty, fmtInt, Section } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import { activeConnection } from "@/lib/calendars/store";
import { getCategories } from "@/lib/categories";
import { istToday, listCalendar, listLinkablePosts, PHASES, weekStartOf, type CalendarItem, type EvidenceItem } from "@/lib/seo-intel/calendar";
import { findSimilarTitles } from "@/lib/seo-intel/editorial";
import { addDays } from "@/lib/seo-intel/sqlutil";
import { automationOverview } from "@/lib/editorial/overview";
import { brokenLivePosts, driftLivePosts } from "@/lib/editorial/reverify";
import { editorialTimeZone, FAILED_STATES, STATE_LABELS, type PipelineState } from "@/lib/editorial/pipeline";
import { getEditorialSettings } from "@/lib/editorial/settings";
import { CALENDAR_SOURCE_LABEL } from "@/lib/editorial/source-labels";
import { getStuckSettings, stuckItems } from "@/lib/editorial/stuck-alerts";

export const metadata = { title: "Editorial calendar" };

const SOURCE_LABEL = CALENDAR_SOURCE_LABEL;
/** The overview's windows (D-155), as on Pipeline before D-212. */
const OVERVIEW_WINDOWS = [7, 30];
const SORTS = { date: "Date", priority: "Priority", title: "Title", newest: "Newest" } as const;
type Sort = keyof typeof SORTS;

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
        <div className="mt-3 rounded-md border border-amber-300/80 bg-amber-50/70 px-3 py-2 text-xs text-warning-strong dark:border-amber-500/30 dark:bg-amber-500/10">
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
        <p className="mt-3 rounded-md border border-warning-line bg-warning-soft px-3 py-2 text-sm text-warning-strong">
          {pendingNote(item)}
        </p>
      )}
      {item.draft === "failed" && item.agentFailure && <p className="mt-2 text-sm text-danger">Last attempt failed: {item.agentFailure}</p>}
      {(item.flagErrors > 0 || item.flagWarnings > 0) && item.draft !== "published" && (
        <div className="mt-2 rounded-md border border-line bg-surface-muted px-3 py-2 text-xs text-fg-muted">
          <p className="font-medium text-fg">
            Fact-check notes from the SEO agent: {item.flagErrors} error(s), {item.flagWarnings} warning(s)
          </p>
          {blockingFlags.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-danger">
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
          fromGit: item.source === "git",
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
  const currentWeek = weekStartOf(today);

  const db = await getDb();
  const stuckSettings = await getStuckSettings(db);
  const days = OVERVIEW_WINDOWS.includes(Number(sp.days)) ? Number(sp.days) : 7;
  const [cal, owners, cmsCategories, linkablePosts, publishedPosts, automation, stuck, connection, overview, reverifyBroken, reverifyDrift] = await Promise.all([
    listCalendar(),
    db.execute(sql`select id, coalesce(nullif(name, ''), email) as name from "user" where role in ('admin', 'author') order by name`).then((r) => rowsOf<{ id: string; name: string }>(r)),
    getCategories(),
    listLinkablePosts(),
    db.execute(sql`select id, title, '/' || collection || '/' || slug as path from post where status = 'published' and deleted_at is null and collection = 'blog'`).then((r) => rowsOf<PublishedRef>(r)),
    getEditorialSettings(),
    stuckItems(stuckSettings, new Date(), db),
    activeConnection(),
    automationOverview(days, new Date(), db),
    // D-291: live posts whose lab-verified commands broke at the weekly re-verification (none before migration 0094).
    brokenLivePosts(db).catch(() => []),
    // D-299: live posts whose commands still pass but print something else than their golden output (none before 0096).
    driftLivePosts(db).catch(() => []),
  ]);

  const categoryOptions: CategoryOption[] = cmsCategories.map((c) => ({ slug: c.slug, label: c.label }));
  const matching = applyFilters(cal.all, f, false);
  const counts = { all: matching.length, ...Object.fromEntries(PHASES.map((p) => [p, matching.filter((i) => i.phase === p).length])) } as Record<string, number>;
  const shown = sortItems(applyFilters(cal.all, f), f.sort);
  const categories = [...new Set([...categoryOptions.map((c) => c.slug), ...cal.all.map((i) => i.category).filter((c): c is string => !!c)])].sort();
  const clusters = [...new Set(cal.all.map((i) => i.cluster).filter((c): c is string => !!c))].sort();

  // Cadence summary across this week (IST).
  const weekEnd = addDays(currentWeek, 6);
  const scheduledThisWeek = cal.all.filter((i) => i.draft === "scheduled" && i.calendarDate && i.calendarDate >= currentWeek && i.calendarDate <= weekEnd).length;
  const readyToSchedule = cal.all.filter((i) => i.draft === "ready").length;
  const pastDue = cal.all.filter((i) => i.overdue).length;
  const failed = cal.all.filter((i) => FAILED_STATES.has(i.pipelineState as PipelineState)).length;
  const readyToReview = cal.all.filter((i) => i.pipelineState === "ready_for_review").length;
  // D-219: Git articles are never dated automatically (D-199), so the Scheduled landing tab does not list them.
  const gitUndated = cal.all
    .filter((i) => i.source === "git" && i.phase === "unscheduled")
    .map((i) => ({ id: i.id, title: i.title, href: `?phase=unscheduled&source=git#item-${i.id}` }));
  // This week's next dates: dated items from today on that are not published yet, soonest first.
  const nextDates = cal.all
    .filter((i) => i.phase === "scheduled" && i.calendarDate && i.calendarDate >= today)
    .sort((a, b) => a.calendarDate!.localeCompare(b.calendarDate!) || (a.calendarTime ?? "").localeCompare(b.calendarTime ?? ""))
    .slice(0, 5)
    .map((i) => ({ id: i.id, title: i.title, date: i.calendarDate!, time: i.calendarTime }));
  const writingItems = cal.all
    .filter((i) => i.draft === "writing")
    .map((i) => ({ id: i.id, title: i.title, step: i.agentRunStep, startedAt: i.agentStartedAt }));

  const keep = (over: Record<string, string>) => {
    const q = new URLSearchParams();
    for (const [k, raw] of Object.entries({ ...f, ...(days !== 7 ? { days: String(days) } : {}), ...over })) {
      const v = k === "phase" ? phaseParam(raw) : raw;
      if (v && !(k === "sort" && v === "date")) q.set(k, v);
    }
    return `?${q.toString()}`;
  };
  const filtered = !!(f.source || f.category || f.cluster || f.draft || f.due || f.q);
  const select = "min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";

  return (
    <>
      <AdminHeader
        title="Editorial calendar"
        description="Plan blog and news items. The SEO agent researches each draft (content_research_agent_flow), writes it from that research (draft_topic_flow) and adds its images (add_images_to_draft_flow); you can regenerate a draft with your comments. What is published, and when, follows your publishing policy."
        actions={<Link href={calendarSettingsHref("editorial-publishing")} className={buttonClass("secondary")}>Settings</Link>}
      />
      {/* D-212: what the automation did, what needs a person, this week and the flow buttons; the calendar below is unchanged. */}
      <AutomationOverview
        o={overview}
        timeZone={editorialTimeZone()}
        windows={OVERVIEW_WINDOWS.map((d) => ({ days: d, href: keep({ days: d === 7 ? "" : String(d) }) }))}
        settings={automation}
        settingsHref={calendarSettingsHref("editorial-publishing")}
      />
      <NeedsAttention
        settings={automation}
        failed={failed}
        stuck={stuck}
        stuckAfterHours={stuckSettings.afterHours}
        pastDue={f.due ? 0 : pastDue}
        pastDueHref={keep({ due: "past", phase: "" })}
        readyToReview={readyToReview}
        gitUndated={f.phase === "unscheduled" && (!f.source || f.source === "git") ? [] : gitUndated}
        gitUndatedHref={keep({ phase: "unscheduled", source: "git" })}
        reverifyBroken={reverifyBroken}
        reverifyDrift={reverifyDrift}
        policyHref={calendarSettingsHref("editorial-publishing")}
        stuckHref={calendarSettingsHref("stuck-alerts")}
      />
      <ThisWeek
        scheduledThisWeek={scheduledThisWeek}
        readyToSchedule={readyToSchedule}
        readyHref={keep({ draft: "ready", phase: "" })}
        pastDue={pastDue}
        pastDueHref={keep({ due: "past", phase: "" })}
        next={nextDates}
        connection={<ConnectedCalendarSummary connection={connection} />}
      />
      <QuickActions />

      <CalendarWritingPoller items={writingItems} />

      {cal.truncated && (
        <p role="status" className="mb-4 rounded-md border border-line bg-surface-muted px-3 py-2 text-xs text-fg-muted">
          Showing the latest published history alongside all active items. Use filters or search to narrow down older entries.
        </p>
      )}

      <Card className="mb-6 !p-4">
        <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter the calendar">
          {days !== 7 && <input type="hidden" name="days" value={days} />}
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Status
            <select name="phase" defaultValue={phaseParam(f.phase) || "scheduled"} className={select}>
              <option value="scheduled">Scheduled ({counts.scheduled})</option>
              <option value="unscheduled">Unscheduled ({counts.unscheduled})</option>
              <option value="published">Published ({counts.published})</option>
              <option value="all">All ({counts.all})</option>
            </select>
          </label>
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

      <Section title={`${f.phase ? f.phase[0]!.toUpperCase() + f.phase.slice(1) : "All"} items (${shown.length})`} description="Expand an item to edit its brief, generate or improve its draft, and schedule it.">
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

      <Section title="Add an item" id="add-item">
        <Card>
          {/* ?keyword= comes from Keywords → Plan in calendar: the form starts with it as the target keyword. */}
          <NewCalendarItem categories={categoryOptions} today={today} keyword={(sp.keyword ?? "").trim().slice(0, 120)} />
        </Card>
      </Section>
    </>
  );
}
