import Link from "@/components/admin/AdminLink";
import { redirect } from "next/navigation";
import { Fragment, type ReactNode } from "react";
import { AdminHeader, PILL_TONES } from "@/components/admin/ui";
import { ConnectedCalendarSummary } from "@/components/calendars/ConnectedCalendarSummary";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { DiscoveryActivityView, DiscoveryPeriodFilter, discoveryPeriodOf, loadDiscoveryActivity } from "@/components/editorial/DiscoveryActivity";
import { NeedsAttention } from "@/components/editorial/NeedsAttention";
import { CalendarPanel } from "@/components/editorial/workspace/CalendarPanel";
import { DiscoverySection, loadDiscoverySection } from "@/components/editorial/workspace/DiscoverySection";
import { PlanDashboard } from "@/components/editorial/workspace/PlanDashboard";
import { loadPromotion, PromotionSection } from "@/components/editorial/workspace/PromotionSection";
import { loadRecordDetails, RecordDetails } from "@/components/editorial/workspace/RecordDetails";
import { AddTopicButton, LegacyItemHash } from "@/components/editorial/workspace/PageHelpers";
import { loadResults, ResultsSection } from "@/components/editorial/workspace/ResultsSection";
import { loadReview, ReviewSection } from "@/components/editorial/workspace/ReviewSection";
import { RunAutomationMenu } from "@/components/editorial/workspace/RunAutomationMenu";
import { WeeklyPlanner, type PlannerItem } from "@/components/editorial/workspace/WeeklyPlanner";
import { WorkspaceBulkBar, WorkspaceSelectAll } from "@/components/editorial/workspace/WorkspaceBulkBar";
import { CalendarWritingPoller } from "@/components/seo/CalendarWritingPoller";
import { NewCalendarItem } from "@/components/seo/NewCalendarItem";
import { Empty } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import { adminBadges } from "@/lib/admin-badges";
import { activeConnection } from "@/lib/calendars/store";
import { getCategories } from "@/lib/categories";
import { calendarSectionHref, keepOf, LEGACY_DISCOVERY_KEYS, openPanelsOf, panelToggleHref, withPanels, type CalendarPanel as PanelId } from "@/lib/editorial/calendar-address-keys";
import { resolveDiscoveryScope } from "@/lib/editorial/discovery-activity";
import { discoveryAddress } from "@/lib/editorial/legacy-calendar-addresses";
import { maintenanceAttention } from "@/lib/editorial/maintenance";
import { brokenLivePosts, driftLivePosts } from "@/lib/editorial/reverify";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { planDashboard } from "@/lib/editorial/plan-dashboard";
import { plannerRange } from "@/lib/editorial/planner-range";
import { getStoredEditorialSettings } from "@/lib/editorial/settings";
import { EmergencyControl } from "@/components/editorial/workspace/EmergencyControl";
import { listRuns } from "@/lib/crewai/runs";
import { flowLabel } from "@/lib/crewai/flows";
import { effectiveEditorialSettings, MODE_LABELS } from "@/lib/editorial/policy";
import { getRankingSettings } from "@/lib/editorial/ranking";
import { perRunCap, runCapacity } from "@/lib/editorial/topic-flows";
import { getDb } from "@/db";
import { sourceLabel } from "@/lib/editorial/source-labels";
import { getStuckSettings, stuckItems } from "@/lib/editorial/stuck-alerts";
import {
  BUCKETS,
  CONTENT_TYPES,
  COUNT_LINE,
  SUMMARY_LABEL,
  CURRENT_WORKFLOW_STAGES,
  filterOptions,
  PAGE_SIZES,
  parseKey,
  parseWorkspaceQuery,
  plannerItems,
  PRIORITIES,
  queryWorkspace,
  SORTS,
  STAGE_LABEL,
  todayInSiteZone,
  VALIDATIONS,
  WORKFLOW_STAGE_LABEL,
  workspaceCounts,
  workspaceRow,
  legacyWorkspaceParams,
  type StatusFilter,
  type ValidationFilter,
  type WorkspaceRow,
  type WorkspaceSort,
} from "@/lib/editorial/workspace";
import { addLocalDays } from "@/lib/editorial/zoned";

export const dynamic = "force-dynamic";
export const metadata = { title: "Editorial Calendar" };

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The list's own query keys; the panels' keys and the open row (open) are kept beside them. */
const LIST_KEYS = ["status", "q", "validation", "category", "type", "source", "stage", "from", "to", "author", "sort", "size", "page"] as const;

const DAY_FMT = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });

function Pill({ r }: { r: Pick<WorkspaceRow, "stage"> }) {
  const s = STAGE_LABEL[r.stage];
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[s.tone]}`}>{s.label}</span>;
}

/** A row's source as a quiet pill (D-322). */
const SOURCE_PILL = "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset bg-surface-sunken text-fg-muted ring-line";
const PRIORITY_TONE = { high: "font-semibold text-fg", medium: "text-fg-muted", low: "text-fg-subtle" } as const;
const fmtDay = (r: WorkspaceRow) => (r.scheduledDate ? `${DAY_FMT(r.scheduledDate, { day: "numeric", month: "short", year: "numeric" })}${r.scheduledTime ? ` ${r.scheduledTime}` : ""}` : "");
const rowId = (key: string) => `row-${key.replace(":", "-")}`;
const validationLabel = (v: string | null) => (v ? (VALIDATIONS[v as ValidationFilter] ?? v) : VALIDATIONS.none);

/**
 * Editorial → Calendar (Phase 03, D-342; D-306, D-315 before it): the one Calendar page. Its header (Add Topic, Run
 * Automation, Editorial Settings), the status counts (informational, no links), Needs Attention when something needs a
 * person, the weekly planner, every topic, calendar item, draft and post as one list (one record per topic) with
 * server-side filters, sorting and pages, a row's details when it is open, and the review queue, Discovery activity,
 * the performance summary and Promotion as expandable panels. Which panels are open is the address's `panels` (the
 * planner alone by default); a closed panel loads none of its data. The menu has one Calendar entry with no sub-items,
 * and the old sub-pages redirect here with their query (D-342).
 */
/** KAN-162: the Emergency control panel's queue shows this many runs; the rest are on the Runs page. */
const QUEUE_SHOWN = 25;

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Raw> }) {
  const input = await searchParams;
  // Discovery's keys from before D-315 (the funnel's `days`/`run`, Discovery activity's `activity…`).
  if ([...LEGACY_DISCOVERY_KEYS, "days", "run"].some((k) => first(input[k]))) redirect(discoveryAddress(input));
  const panels = openPanelsOf(input);
  const isOpen = (p: PanelId) => panels.includes(p);
  // The address with every value single and the open panels written out, so each section's links keep the rest.
  const raw = withPanels(input);
  const tz = editorialTimeZone();
  const today = todayInSiteZone();
  const now = new Date();
  const sp = legacyWorkspaceParams(raw, today);
  const f = parseWorkspaceQuery(sp);
  const openKey = parseKey(sp.open);
  const open = openKey ? `${openKey.kind}:${openKey.id}` : null;

  // The planner's week or month.
  const view = raw.view === "month" ? "month" : "week";
  const anchor = raw.week && /^\d{4}-\d{2}-\d{2}$/.test(raw.week) ? raw.week : today;
  const range = plannerRange(anchor, view, today);
  const discoveryPeriod = isOpen("discovery") ? discoveryPeriodOf(raw, now, tz) : null;

  const stuckSettings = await getStuckSettings();
  const [page, counts, options, categories, settings, stuck, pastDue, gitUndated, reverifyBroken, reverifyDrift, maintenance, openRow, reviewWaiting, planner, connection, review, discovery, results, promotion, queue] = await Promise.all([
    queryWorkspace(f),
    workspaceCounts(f),
    filterOptions(),
    getCategories().then((cs) => cs.map((c) => ({ slug: c.slug, label: c.label }))),
    getStoredEditorialSettings(),
    stuckItems(stuckSettings, now),
    queryWorkspace({ status: "scheduled", to: addLocalDays(today, -1), pageSize: 1 }).then((p) => p.total),
    queryWorkspace({ status: "validated", source: "git", sort: "newest", pageSize: 20 }).then((p) => p.rows),
    // D-291 / D-299: live posts whose lab-verified commands broke or drifted at the weekly re-verification.
    brokenLivePosts().catch(() => []),
    driftLivePosts().catch(() => []),
    // D-356: live articles content maintenance found needing a person.
    maintenanceAttention().catch(() => []),
    open ? workspaceRow(open) : Promise.resolve(null),
    adminBadges().then((b) => b.review).catch(() => null),
    // The panels' data, only for the open ones.
    isOpen("planner") ? plannerItems(range.from, range.to) : Promise.resolve(null),
    isOpen("planner") ? activeConnection() : Promise.resolve(null),
    isOpen("review") ? loadReview(raw) : Promise.resolve(null),
    discoveryPeriod
      ? resolveDiscoveryScope(discoveryPeriod, now).then((scope) =>
          Promise.all([loadDiscoveryActivity(raw, { now, timeZone: tz, period: discoveryPeriod, scope }), loadDiscoverySection(raw, { now, timeZone: tz, period: discoveryPeriod, scope })]),
        )
      : Promise.resolve(null),
    isOpen("results") ? loadResults(raw) : Promise.resolve(null),
    isOpen("promotion") ? loadPromotion(raw) : Promise.resolve(null),
    // KAN-162: the queued and running flow runs, one more than shown to know whether there are more.
    isOpen("control") ? listRuns({ status: "active", limit: QUEUE_SHOWN + 1 }).catch(() => []) : Promise.resolve(null),
  ]);

  // The open row's details: loaded only for that one row.
  const openTarget = (open && page.rows.find((r) => r.key === open)) || openRow;
  const details = openTarget ? await loadRecordDetails(openTarget) : null;

  // Addresses: the list's filters, the open row and the rest (panels, the planner's week, a panel's filters) are kept
  // apart so each control changes only its own part.
  const rest = keepOf(raw, [...LIST_KEYS, "open", "keyword"]);
  const listValue: Record<(typeof LIST_KEYS)[number], string | undefined> = {
    status: f.status === "active" ? undefined : f.status,
    q: f.q,
    validation: f.validation,
    category: f.category,
    type: f.type,
    source: f.source,
    stage: f.stage,
    from: f.from,
    to: f.to,
    author: f.author,
    sort: f.sort === "updated" ? undefined : f.sort,
    size: f.pageSize === 25 ? undefined : String(f.pageSize),
    page: f.page > 1 ? String(f.page) : undefined,
  };
  const listQuery = new URLSearchParams(rest);
  for (const k of LIST_KEYS) if (listValue[k]) listQuery.set(k, listValue[k]!);
  const href = (list: Record<string, string | null>, extra: Record<string, string | null> = {}, hash = "#list") => {
    const q = new URLSearchParams(listQuery);
    for (const [k, v] of Object.entries(list)) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    for (const [k, v] of Object.entries(extra)) if (v) q.set(k, v);
    const s = q.toString();
    return `/admin/calendar${s ? `?${s}` : ""}${hash}`;
  };
  const statusHref = (s: StatusFilter) => href({ status: s === "active" ? null : s, page: null });
  const rowHref = (key: string, close: boolean) => href({}, close ? {} : { open: key }, `#${rowId(key)}`);
  const sortHref = (s: WorkspaceSort) => href({ sort: s === "updated" ? null : s, page: null });
  const writing = page.rows.filter((r) => r.stage === "drafting" && r.calendarId).map((r) => ({ id: r.calendarId!, title: r.title, step: null, startedAt: null }));
  const filtered = !!(f.q || f.validation || f.category || f.type || f.source || f.stage || f.from || f.to || f.author);
  const statusLabel = f.status === "active" ? "Open items" : f.status === "all" ? "All items" : BUCKETS.find((b) => b.id === f.status)!.label;
  const select = "min-h-9 w-full min-w-0 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
  const field = "grid min-w-0 gap-1 text-xs font-medium text-fg-muted";
  const moreFilters = !!(f.validation || f.source || f.stage || f.from || f.to || f.author || f.pageSize !== 25);
  const openOnPage = !!open && page.rows.some((r) => r.key === open);
  const COLUMNS = 10;
  const catLabel = (slug: string | null) => (slug ? (categories.find((c) => c.slug === slug)?.label ?? slug) : "");

  /** A column heading that sorts the list by it (the list's own order, kept in the address). */
  const sortable = (s: WorkspaceSort, label: string, className: string) => {
    const current = f.sort === s;
    return (
      <th scope="col" className={className} aria-sort={current ? (s === "title" || s === "scheduled" || s === "type" || s === "category" || s === "source" || s === "stage" ? "ascending" : "descending") : undefined}>
        <Link prefetch={false} scroll={false} href={sortHref(current ? "updated" : s)} className={`hover:text-fg hover:underline ${current ? "font-semibold text-fg" : ""}`} title={current ? "Sort by last updated" : `Sort by ${SORTS[s].toLowerCase()}`}>
          {label}
          {current && <span aria-hidden="true"> ↓</span>}
        </Link>
      </th>
    );
  };

  // The planner panel: dated items, each opening its row on the list (with the rest of the address kept).
  let plannerPanel: ReactNode = null;
  if (planner) {
    const rules = [
      settings.limits.perDay !== null ? `At most ${settings.limits.perDay} a day` : null,
      settings.limits.perWeek !== null ? `at most ${settings.limits.perWeek} a week` : null,
      settings.limits.minGapMinutes !== null ? `at least ${settings.limits.minGapMinutes} minutes apart` : null,
    ].filter(Boolean);
    // KAN-166 (D-387): what the next scheduling run could take now, and which limit sets it (read only).
    const capacityReason = await getRankingSettings()
      .then(async (ranking) => (await runCapacity(await getDb(), null, perRunCap(ranking.selection.maxPerRun), ranking, now, { slots: true, editorial: effectiveEditorialSettings(settings) })).reason)
      .catch(() => null);
    const rulesText = `${rules.length ? `${rules.join(", ")}.` : "No publication limits are set."}${settings.requireApproval ? " A person approves each post before it is scheduled." : ""}${capacityReason ? ` ${capacityReason}` : ""}`;
    const items: PlannerItem[] = planner
      .filter((r) => r.scheduledDate && r.calendarId)
      .map((r) => ({
        key: r.key,
        calendarId: r.calendarId!,
        title: r.title,
        date: r.scheduledDate!,
        time: r.scheduledTime,
        label: STAGE_LABEL[r.stage].label,
        tone: STAGE_LABEL[r.stage].tone,
        movable: r.movable,
        href: href({ status: "all", page: null }, { open: r.key }, `#${rowId(r.key)}`),
      }));
    const dashboard = planDashboard(
      planner.filter((r) => r.calendarId),
      range.days.filter((d) => !d.outside).map((d) => d.date),
      today,
      { category: (k: string) => catLabel(k) || k, source: sourceLabel },
    );
    const plannerQuery = new URLSearchParams(Object.entries(raw).filter(([k]) => k !== "week" && k !== "view")).toString();
    plannerPanel = (
      <>
        <WeeklyPlanner view={view} days={range.days} items={items} title={range.title} query={plannerQuery} prev={range.prev} next={range.next} today={today} timeZone={tz} rules={rulesText} connection={<ConnectedCalendarSummary connection={connection} />} />
        <PlanDashboard data={dashboard} period={view} />
      </>
    );
  }

  const panel = (id: PanelId, title: string, summary: ReactNode, body: ReactNode) => (
    <CalendarPanel id={id} title={title} summary={summary} open={isOpen(id)} toggleHref={panelToggleHref(raw, id, !isOpen(id))}>
      {body}
    </CalendarPanel>
  );

  return (
    <>
      <LegacyItemHash />
      <AdminHeader
        title="Editorial Calendar"
        description="Manage content from discovery to publication."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <AddTopicButton />
            <RunAutomationMenu />
            <Link href={calendarSettingsHref("editorial-publishing")} className={buttonClass("secondary")}>
              Editorial Settings
            </Link>
          </div>
        }
      />

      {/* What the SEO agent is writing now, first on the page (D-322, the owner's request). */}
      <CalendarWritingPoller items={writing} />

      {/* Section 2: the counts, informational only (Phase 03): the list's Status filter chooses a status. */}
      <section aria-labelledby="summary-h" className="mb-4">
        <h2 id="summary-h" className="sr-only">
          Summary
        </h2>
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm" data-summary="">
          {COUNT_LINE.map((id) => (
            <div key={id} className="flex items-baseline gap-1.5" data-count={id}>
              <dt className="text-fg-muted">{SUMMARY_LABEL[id]}</dt>
              <dd className="font-semibold tabular-nums text-fg">{counts[id]}</dd>
            </div>
          ))}
        </dl>
      </section>

      <NeedsAttention
        settings={settings}
        failed={counts.failed}
        failedHref={statusHref("failed")}
        stuck={stuck}
        stuckAfterHours={stuckSettings.afterHours}
        pastDue={f.status === "scheduled" && f.to ? 0 : pastDue}
        pastDueHref={href({ status: "scheduled", to: addLocalDays(today, -1), from: null, page: null })}
        readyToReview={counts.awaiting_review}
        reviewHref={statusHref("awaiting_review")}
        gitUndated={
          f.source === "git"
            ? []
            : gitUndated.filter((r) => r.calendarId).map((r) => ({ id: r.calendarId!, title: r.title, href: href({ status: "validated", source: "git", page: null }, { open: r.key }, `#${rowId(r.key)}`) }))
        }
        gitUndatedHref={href({ status: "validated", source: "git", page: null })}
        reverifyBroken={reverifyBroken}
        reverifyDrift={reverifyDrift}
        maintenance={maintenance}
        policyHref={calendarSettingsHref("editorial-publishing")}
        modeHref={panelToggleHref(raw, "control", true)}
        stuckHref={calendarSettingsHref("stuck-alerts")}
      />

      {/* Section 4: the planner (Phase 03: a collapsible panel of the page, open by default). */}
      {panel("planner", "Calendar planner", `${range.title}. Move a dated item to another day here.`, plannerPanel)}

      {/* Section 5: the unified content list. */}
      <section id="list" aria-labelledby="list-h" className="mb-8 scroll-mt-24">
        <h2 id="list-h" className="mb-3 text-lg font-semibold text-fg">
          {statusLabel} <span className="text-sm font-normal text-fg-muted">({page.total})</span>
        </h2>
        {/* D-330: the filters, the bulk actions and the list share one box. */}
        <div className="overflow-hidden rounded-xl border border-line bg-surface" data-list-box="">
          <form method="get" action="/admin/calendar#list" aria-label="Filter the list" className="grid grid-cols-2 gap-3 border-b border-line p-3 sm:grid-cols-3 lg:grid-cols-6">
            {/* The rest of the address (open panels, the planner's week, a panel's filters) stays as it is. */}
            {Object.entries(rest).map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
            <label className={`${field} col-span-2 sm:col-span-3 lg:col-span-2`}>
              Search
              <input type="search" name="q" defaultValue={f.q ?? ""} placeholder="Title" className={select} />
            </label>
            <label className={field}>
              Status
              <select name="status" defaultValue={f.status} className={select}>
                <option value="active">Open items</option>
                {BUCKETS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
                <option value="all">All but the trash</option>
              </select>
            </label>
            <label className={field}>
              Category
              <select name="category" defaultValue={f.category ?? ""} className={select}>
                <option value="">Any</option>
                {options.categories.map((c) => (
                  <option key={c} value={c}>
                    {catLabel(c)}
                  </option>
                ))}
              </select>
            </label>
            <label className={field}>
              Type
              <select name="type" defaultValue={f.type ?? ""} className={select}>
                <option value="">Any</option>
                {Object.entries(CONTENT_TYPES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label className={field}>
              Sort
              <select name="sort" defaultValue={f.sort} className={select}>
                {Object.entries(SORTS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {/* D-315: the filters used less often fold away, so the list starts higher on the page. */}
            <details open={moreFilters} className="col-span-2 sm:col-span-3 lg:col-span-6">
              <summary className="cursor-pointer text-xs font-medium text-fg-muted">More filters</summary>
              <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
                <label className={field}>
                  Validation
                  <select name="validation" defaultValue={f.validation ?? ""} className={select}>
                    <option value="">All</option>
                    {Object.entries(VALIDATIONS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={field}>
                  Source
                  <select name="source" defaultValue={f.source ?? ""} className={select}>
                    <option value="">Any</option>
                    {options.sources.map((s) => (
                      <option key={s} value={s}>
                        {sourceLabel(s)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={field}>
                  Workflow stage
                  <select name="stage" defaultValue={f.stage ?? ""} className={select}>
                    <option value="">Any</option>
                    {CURRENT_WORKFLOW_STAGES.map((s) => (
                      <option key={s} value={s}>
                        {WORKFLOW_STAGE_LABEL[s]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={field}>
                  Author
                  <select name="author" defaultValue={f.author ?? ""} className={select}>
                    <option value="">Anyone</option>
                    {options.authors.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={field}>
                  Scheduled from
                  <input type="date" name="from" defaultValue={f.from ?? ""} className={select} />
                </label>
                <label className={field}>
                  Scheduled to
                  <input type="date" name="to" defaultValue={f.to ?? ""} className={select} />
                </label>
                <label className={field}>
                  Per page
                  <select name="size" defaultValue={String(f.pageSize)} className={select}>
                    {PAGE_SIZES.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </details>
            <div className="col-span-2 flex items-end gap-2 sm:col-span-3 lg:col-span-6">
              <button type="submit" className={buttonClass("primary", "sm")}>
                Apply
              </button>
              {(filtered || f.sort !== "updated" || f.pageSize !== 25) && (
                <Link className={buttonClass("ghost", "sm")} href={href({ q: null, validation: null, category: null, type: null, source: null, stage: null, from: null, to: null, author: null, sort: null, size: null, page: null })}>
                  Clear filters
                </Link>
              )}
            </div>
          </form>

          <WorkspaceBulkBar listId="calendar-list" categories={categories.map((c) => ({ value: c.slug, label: c.label }))} authors={options.authors.map((a) => ({ value: a.id, label: a.name }))} />

          {page.rows.length ? (
            // Phase 03: the owner's columns. A narrower screen moves type, category, source, validation and priority
            // under the title, and below 1024 px the date may wrap (KAN-167: at 768 px, beside the menu, the list was 34 px
            // wider than its box); a phone draws each row as a card (data-stack) with every value under its column's name.
            <div className="overflow-x-auto">
              <table id="calendar-list" data-stack="" className="w-full border-collapse text-sm">
                <thead className="border-b border-line bg-surface-muted text-left text-xs font-medium text-fg-muted">
                  <tr>
                    <th scope="col" className="w-10 px-3 py-2">
                      <WorkspaceSelectAll listId="calendar-list" />
                    </th>
                    {sortable("title", "Title", "py-2 pr-4")}
                    {sortable("type", "Type", "hidden w-20 py-2 pr-4 xl:table-cell")}
                    {sortable("category", "Category", "hidden w-32 py-2 pr-4 xl:table-cell")}
                    {sortable("source", "Source", "hidden w-32 py-2 pr-4 lg:table-cell")}
                    {sortable("validation", "Validation", "hidden w-28 py-2 pr-4 lg:table-cell")}
                    {sortable("stage", "Workflow stage", "hidden w-40 py-2 pr-4 sm:table-cell")}
                    {sortable("priority", "Priority", "hidden w-20 py-2 pr-4 lg:table-cell")}
                    {sortable("scheduled", "Scheduled date", "hidden w-32 py-2 pr-4 sm:table-cell lg:whitespace-nowrap")}
                    <th scope="col" className="w-24 py-2 pr-3 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((r) => {
                    const isRowOpen = open === r.key;
                    const source = r.source ? (
                      <span className={SOURCE_PILL} data-source={r.source}>
                        {sourceLabel(r.source)}
                      </span>
                    ) : null;
                    return (
                      <Fragment key={r.key}>
                        <tr id={rowId(r.key)} data-row={r.key} className={`scroll-mt-24 border-b border-line align-top last:border-b-0 ${isRowOpen ? "bg-surface-muted" : "hover:bg-surface-muted/50"}`}>
                          <td className="px-3 py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`Select “${r.title}”`}
                              data-key={r.key}
                              data-title={r.title}
                              data-calendar={r.calendarId ?? ""}
                              data-topic={r.topicId ?? ""}
                              data-stage={r.stage}
                              data-pipeline={r.pipelineState ?? ""}
                              data-post={r.postStatus ?? ""}
                            />
                          </td>
                          <td className="min-w-0 py-2.5 pr-4" data-phone-lead="">
                            <Link prefetch={false} href={rowHref(r.key, isRowOpen)} scroll={false} className="font-medium text-fg [overflow-wrap:anywhere] hover:underline">
                              {r.title}
                            </Link>
                            <p className="mt-0.5 hidden text-xs text-fg-subtle sm:block xl:hidden" data-meta="">
                              {[CONTENT_TYPES[r.contentType], catLabel(r.category)].filter(Boolean).join(" · ")}
                              <span className="lg:hidden">
                                {r.source ? ` · ${sourceLabel(r.source)}` : ""} · {validationLabel(r.validation)}
                                {r.priority ? ` · ${PRIORITIES[r.priority]} priority` : ""}
                              </span>
                            </p>
                            {r.pipelineNote && (r.bucket === "failed" || r.bucket === "in_progress") && <p className="mt-1 line-clamp-2 text-xs text-fg-subtle [overflow-wrap:anywhere]">{r.pipelineNote}</p>}
                          </td>
                          <td className="hidden py-2.5 pr-4 text-fg-muted xl:table-cell">{CONTENT_TYPES[r.contentType]}</td>
                          <td className="hidden py-2.5 pr-4 text-fg-muted xl:table-cell">{catLabel(r.category) || null}</td>
                          <td className="hidden py-2.5 pr-4 lg:table-cell">{source}</td>
                          <td className="hidden py-2.5 pr-4 text-fg-muted lg:table-cell" data-validation={r.validation ?? "none"}>
                            {validationLabel(r.validation)}
                          </td>
                          <td className="hidden py-2.5 pr-4 sm:table-cell">
                            <Pill r={r} />
                            {r.workflowStage && <p className="mt-1 text-xs text-fg-subtle">{WORKFLOW_STAGE_LABEL[r.workflowStage]}</p>}
                          </td>
                          <td className="hidden py-2.5 pr-4 lg:table-cell" data-priority={r.priority ?? ""}>
                            {r.priority ? (
                              <span className={PRIORITY_TONE[r.priority]} title={r.score !== null ? `Topic score ${Math.round(r.score * 100)}%` : undefined}>
                                {PRIORITIES[r.priority]}
                              </span>
                            ) : null}
                          </td>
                          <td className="hidden py-2.5 pr-4 text-fg-muted sm:table-cell lg:whitespace-nowrap">{fmtDay(r) || null}</td>
                          <td className="py-2 pr-3 text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              <Link prefetch={false} href={rowHref(r.key, isRowOpen)} scroll={false} className={buttonClass("ghost", "sm")} aria-label={`${isRowOpen ? "Close" : "Open"} the details of “${r.title}”`}>
                                {isRowOpen ? "Close" : "Details"}
                              </Link>
                              {/* Contextual actions: review a draft that waits for a person, promote a published one. */}
                              {r.bucket === "awaiting_review" && r.postId && (
                                <Link prefetch={false} href={`/admin/posts/${r.postId}`} className={buttonClass("secondary", "sm")} aria-label={`Review “${r.title}”`}>
                                  Review
                                </Link>
                              )}
                              {r.bucket === "published" && (
                                <Link prefetch={false} href={calendarSectionHref("promotion", rest, { pshow: "strategies" })} scroll={false} className={buttonClass("ghost", "sm")} aria-label={`Promote “${r.title}”`}>
                                  Promote
                                </Link>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isRowOpen && (
                          <tr className="border-b border-line bg-surface-muted" data-details="">
                            <td colSpan={COLUMNS} className="px-1 pb-4 pt-1 sm:px-3">
                              {details && <RecordDetails data={details} tz={tz} today={today} />}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-3">
              <Empty>{filtered ? "No item matches these filters." : f.status === "active" ? "The calendar is empty. Add a topic, or run topic discovery." : "No item has this status."}</Empty>
            </div>
          )}
        </div>

        {page.pages > 1 && (
          <nav aria-label="Pages" className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            {page.page > 1 && (
              <Link prefetch={false} className={buttonClass("secondary", "sm")} href={href({ page: page.page === 2 ? null : String(page.page - 1) })}>
                ‹ Previous
              </Link>
            )}
            <span className="text-fg-muted">
              Page {page.page} of {page.pages}
            </span>
            {page.page < page.pages && (
              <Link prefetch={false} className={buttonClass("secondary", "sm")} href={href({ page: String(page.page + 1) })}>
                Next ›
              </Link>
            )}
          </nav>
        )}
      </section>

      {/* Section 6, for a row opened by its address (a planner item, an alert) that the list's filters leave out. */}
      {openRow && !openOnPage && (
        <section aria-labelledby="open-h" id={rowId(openRow.key)} className="mb-8 scroll-mt-24 rounded-xl border border-accent bg-surface p-4 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 id="open-h" className="mr-auto text-base font-semibold text-fg [overflow-wrap:anywhere]">
              {openRow.title}
            </h2>
            <Pill r={openRow} />
            <Link href={href({})} scroll={false} className={buttonClass("ghost", "sm")}>
              Close
            </Link>
          </div>
          {details && <RecordDetails data={details} tz={tz} today={today} />}
        </section>
      )}

      {/* The review queue: drafts waiting for a person, with its own filters (D-314; a menu sub-item until Phase 03). */}
      {panel("review", "Review queue", reviewWaiting === null ? "AI-drafted changes and articles waiting for you." : `${reviewWaiting} ${reviewWaiting === 1 ? "draft waits" : "drafts wait"} for review.`, review && <ReviewSection data={review} raw={raw} />)}

      {/* Section 7: Discovery activity and the discovery funnel, under one period. */}
      {panel(
        "discovery",
        "Discovery activity",
        "What each topic discovery run found and where its topics went.",
        discovery && discoveryPeriod && (
          <>
            <DiscoveryPeriodFilter period={discoveryPeriod} query={raw} basePath="/admin/calendar" />
            <DiscoveryActivityView data={discovery[0]} query={raw} basePath="/admin/calendar" timeZone={tz} />
            <DiscoverySection data={discovery[1]} raw={raw} timeZone={tz} />
          </>
        ),
      )}

      {/* Section 8: the performance summary (Results). */}
      {panel("results", "Performance summary", "Search Console and GA4 numbers for each published calendar article, against its topic score.", results && <ResultsSection data={results} raw={raw} timeZone={tz} />)}

      {/* Promotion: where published articles are worth sharing (contextual promotion actions). */}
      {panel("promotion", "Promotion", "Where each published article is worth sharing. Nothing is posted automatically.", promotion && <PromotionSection data={promotion} raw={raw} />)}

      {/* KAN-162 (D-395): the emergency control (Normal, Drain, Stop, Human approval only) and the queue, admins only. */}
      {panel(
        "control",
        "Emergency control",
        settings.mode === "normal" ? "Normal. Drain, stop or require a person's approval for all automation, and cancel queued or running work." : `${MODE_LABELS[settings.mode]} is on. Open to change it or cancel queued work.`,
        queue && (
          <EmergencyControl
            mode={settings.mode}
            version={settings.modeVersion}
            changedBy={settings.modeChangedBy}
            changedAt={settings.modeChangedAt}
            reason={settings.modeReason}
            queue={queue.slice(0, QUEUE_SHOWN).map((r) => ({ runId: r.runId, number: r.number, flowLabel: flowLabel(r.flow), status: r.status, currentStep: r.currentStep, triggeredBy: r.triggeredBy, startedAt: r.startedAt }))}
            more={queue.length > QUEUE_SHOWN}
            runsHref="/admin/crewai/runs?status=active"
            timeZone={tz}
          />
        ),
      )}

      <details id="add-item" open={!!raw.keyword} className="mb-8 rounded-xl border border-line bg-surface p-4 shadow-sm">
        <summary className="cursor-pointer text-base font-semibold text-fg">Add Topic</summary>
        <div className="mt-3">
          {/* ?keyword= comes from Keywords → Plan in calendar: the form starts with it as the target keyword. */}
          <NewCalendarItem categories={categories} today={today} keyword={(raw.keyword ?? "").trim().slice(0, 120)} />
        </div>
      </details>
    </>
  );
}
