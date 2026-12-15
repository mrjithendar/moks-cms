import Link from "@/components/admin/AdminLink";
import { redirect } from "next/navigation";
import { sectionPageOf } from "@/lib/editorial/calendar-address-keys";
import { Fragment } from "react";
import { AdminHeader, PILL_TONES } from "@/components/admin/ui";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { NeedsAttention } from "@/components/editorial/NeedsAttention";
import { loadRecordDetails, RecordDetails } from "@/components/editorial/workspace/RecordDetails";
import { AddTopicButton, LegacyItemHash } from "@/components/editorial/workspace/PageHelpers";
import { RunAutomationMenu } from "@/components/editorial/workspace/RunAutomationMenu";
import { WorkspaceBulkBar, WorkspaceSelectAll } from "@/components/editorial/workspace/WorkspaceBulkBar";
import { CalendarWritingPoller } from "@/components/seo/CalendarWritingPoller";
import { NewCalendarItem } from "@/components/seo/NewCalendarItem";
import { Empty } from "@/components/seo/ui";
import { buttonClass } from "@/components/ui/form";
import { getCategories } from "@/lib/categories";
import { brokenLivePosts, driftLivePosts } from "@/lib/editorial/reverify";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getEditorialSettings } from "@/lib/editorial/settings";
import { sourceLabel } from "@/lib/editorial/source-labels";
import { getStuckSettings, stuckItems } from "@/lib/editorial/stuck-alerts";
import {
  BUCKETS,
  CONTENT_TYPES,
  COUNT_LINE,
  CURRENT_WORKFLOW_STAGES,
  filterOptions,
  PAGE_SIZES,
  parseKey,
  parseWorkspaceQuery,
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
  type WorkspaceRow,
} from "@/lib/editorial/workspace";
import { addLocalDays } from "@/lib/editorial/zoned";

export const metadata = { title: "Editorial Calendar" };

type SP = Record<string, string | undefined>;

/** The list's own query keys; the planner's (week, view) and the open row (open) are kept beside them. */
const LIST_KEYS = ["status", "q", "validation", "category", "type", "source", "stage", "from", "to", "author", "sort", "size", "page"] as const;

const DAY_FMT = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });

function Pill({ r }: { r: Pick<WorkspaceRow, "stage"> }) {
  const s = STAGE_LABEL[r.stage];
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[s.tone]}`}>{s.label}</span>;
}

/** A row's source as a quiet pill beside the status (D-322). */
const SOURCE_PILL = "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset bg-surface-sunken text-fg-muted ring-line";
const fmtDay = (r: WorkspaceRow) => (r.scheduledDate ? `${DAY_FMT(r.scheduledDate, { day: "numeric", month: "short", year: "numeric" })}${r.scheduledTime ? ` ${r.scheduledTime}` : ""}` : "");
const fmtUpdated = (iso: string, tz: string) => new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const rowId = (key: string) => `row-${key.replace(":", "-")}`;

/**
 * Calendar (D-306, D-315): the content list. The header's actions, the status counts as one line of filter links,
 * Needs Attention when something needs a person, then every topic, calendar item, draft and post as one list (one
 * record per topic) with server-side filters and pages, all kept in the address. A row's details are loaded only for
 * the row that is open (?open=). The planner, Discovery, the review queue, Results and Promotion are the Calendar's
 * sub-pages (menu sub-items, D-315); an address with one of their keys goes to that page.
 */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  // Links from when the sections were part of this page (D-313, D-314), and the planner's week and view on their own.
  const section = sectionPageOf(raw);
  if (section) redirect(section);
  if ((raw.week || raw.view) && !raw.open && !LIST_KEYS.some((k) => raw[k])) {
    const q = new URLSearchParams();
    if (raw.week) q.set("week", raw.week);
    if (raw.view) q.set("view", raw.view);
    redirect(`/admin/calendar/planner?${q.toString()}`);
  }
  const tz = editorialTimeZone();
  const today = todayInSiteZone();
  const sp = legacyWorkspaceParams(raw, today);
  const f = parseWorkspaceQuery(sp);
  const openKey = parseKey(sp.open);
  const open = openKey ? `${openKey.kind}:${openKey.id}` : null;

  const stuckSettings = await getStuckSettings();
  const [page, counts, options, categories, settings, stuck, pastDue, gitUndated, reverifyBroken, reverifyDrift, openRow] = await Promise.all([
    queryWorkspace(f),
    workspaceCounts(f),
    filterOptions(),
    getCategories().then((cs) => cs.map((c) => ({ slug: c.slug, label: c.label }))),
    getEditorialSettings(),
    stuckItems(stuckSettings, new Date()),
    queryWorkspace({ status: "scheduled", to: addLocalDays(today, -1), pageSize: 1 }).then((p) => p.total),
    queryWorkspace({ status: "validated", source: "git", sort: "newest", pageSize: 20 }).then((p) => p.rows),
    // D-291 / D-299: live posts whose lab-verified commands broke or drifted at the weekly re-verification.
    brokenLivePosts().catch(() => []),
    driftLivePosts().catch(() => []),
    open ? workspaceRow(open) : Promise.resolve(null),
  ]);

  // The open row's details: loaded only for that one row.
  const openTarget = (open && page.rows.find((r) => r.key === open)) || openRow;
  const details = openTarget ? await loadRecordDetails(openTarget) : null;

  // Addresses: the list's filters and the open row are kept apart so each control changes only its own part.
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
  const listQuery = new URLSearchParams();
  for (const k of LIST_KEYS) if (listValue[k]) listQuery.set(k, listValue[k]!);
  const href = (list: Record<string, string | null>, extra: Record<string, string | null> = {}, hash = "") => {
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
  const writing = page.rows.filter((r) => r.stage === "drafting" && r.calendarId).map((r) => ({ id: r.calendarId!, title: r.title, step: null, startedAt: null }));
  const filtered = !!(f.q || f.validation || f.category || f.type || f.source || f.stage || f.from || f.to || f.author);
  const statusLabel = f.status === "active" ? "Open items" : f.status === "all" ? "All items" : BUCKETS.find((b) => b.id === f.status)!.label;
  const select = "min-h-9 w-full min-w-0 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
  const field = "grid min-w-0 gap-1 text-xs font-medium text-fg-muted";
  const moreFilters = !!(f.validation || f.source || f.stage || f.from || f.to || f.author || f.pageSize !== 25);
  const openOnPage = !!open && page.rows.some((r) => r.key === open);
  // D-315: a column shows only when a row on this page has a value for it.
  const showScore = page.rows.some((r) => r.score !== null);
  const showScheduled = page.rows.some((r) => !!r.scheduledDate);
  const columns = 6 + (showScore ? 1 : 0) + (showScheduled ? 1 : 0);
  const catLabel = (slug: string | null) => (slug ? (categories.find((c) => c.slug === slug)?.label ?? slug) : "");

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

      {/* What the SEO agent is writing now, first on the page (D-322, the owner's request): it was under the filters. */}
      <CalendarWritingPoller items={writing} />

      {/* The counts are filter links on one line (Decisions, Dec 15): no cards. */}
      <nav aria-label="Filter by status" className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {COUNT_LINE.map((id) => {
          const b = BUCKETS.find((x) => x.id === id)!;
          const current = f.status === id;
          return (
            <Link
              key={id}
              href={statusHref(current ? "active" : id)}
              aria-current={current ? "page" : undefined}
              data-count={id}
              className={current ? "font-semibold text-fg underline underline-offset-4" : "text-fg-muted hover:text-fg"}
            >
              {b.label} <span className="tabular-nums">{counts[id]}</span>
            </Link>
          );
        })}
      </nav>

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
        policyHref={calendarSettingsHref("editorial-publishing")}
        stuckHref={calendarSettingsHref("stuck-alerts")}
      />

      <section aria-labelledby="list-h" className="mb-8">
        <h2 id="list-h" className="mb-3 text-lg font-semibold text-fg">
          {statusLabel} <span className="text-sm font-normal text-fg-muted">({page.total})</span>
        </h2>
        {/* D-330: the filters, the bulk actions and the list share one box (the owner, Dec 15: "Open items in one boxed"). */}
        <div className="overflow-hidden rounded-xl border border-line bg-surface" data-list-box="">
        <form method="get" action="/admin/calendar" aria-label="Filter the list" className="grid grid-cols-2 gap-3 border-b border-line p-3 sm:grid-cols-3 lg:grid-cols-6">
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
          // D-315: type, category and source sit under the title, status and workflow stage share a column, and the
          // score and scheduled columns show only when a row on this page has a value, so no column is empty.
          <div className="overflow-x-auto">
            <table id="calendar-list" className="w-full border-collapse text-sm">
              <thead className="border-b border-line bg-surface-muted text-left text-xs font-medium text-fg-muted">
                <tr>
                  <th scope="col" className="w-10 px-3 py-2">
                    <WorkspaceSelectAll listId="calendar-list" />
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    Title
                  </th>
                  <th scope="col" className="hidden w-44 py-2 pr-4 md:table-cell">
                    Status
                  </th>
                  <th scope="col" className="hidden w-36 py-2 pr-4 md:table-cell">
                    Source
                  </th>
                  {showScore && (
                    <th scope="col" className="hidden w-16 py-2 pr-4 text-right lg:table-cell">
                      Score
                    </th>
                  )}
                  {showScheduled && (
                    <th scope="col" className="hidden w-32 whitespace-nowrap py-2 pr-4 sm:table-cell">
                      Scheduled
                    </th>
                  )}
                  <th scope="col" className="hidden w-32 whitespace-nowrap py-2 pr-4 xl:table-cell">
                    Last updated
                  </th>
                  <th scope="col" className="w-20 py-2 pr-3 text-right">
                    <span className="sr-only">Details</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.rows.map((r) => {
                  const isOpen = open === r.key;
                  // D-322: the source has a column of its own, like the status (the owner: "show source for each topic like status").
                  const meta = [CONTENT_TYPES[r.contentType], catLabel(r.category)].filter(Boolean);
                  const source = r.source ? <span className={SOURCE_PILL} data-source={r.source}>{sourceLabel(r.source)}</span> : null;
                  return (
                    <Fragment key={r.key}>
                      <tr id={rowId(r.key)} className={`border-b border-line align-top last:border-b-0 ${isOpen ? "bg-surface-muted" : "hover:bg-surface-muted/50"}`}>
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
                        <td className="min-w-0 py-2.5 pr-4">
                          <Link prefetch={false} href={rowHref(r.key, isOpen)} scroll={false} className="font-medium text-fg [overflow-wrap:anywhere] hover:underline">
                            {r.title}
                          </Link>
                          {meta.length > 0 && <p className="mt-0.5 text-xs text-fg-subtle" data-meta="">{meta.join(" · ")}</p>}
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-fg-subtle md:hidden">
                            <Pill r={r} />
                            {source}
                            {r.scheduledDate && <span className="sm:hidden">{fmtDay(r)}</span>}
                          </div>
                          {r.pipelineNote && (r.bucket === "failed" || r.bucket === "in_progress") && <p className="mt-1 line-clamp-2 text-xs text-fg-subtle [overflow-wrap:anywhere]">{r.pipelineNote}</p>}
                        </td>
                        <td className="hidden py-2.5 pr-4 md:table-cell">
                          <Pill r={r} />
                          {r.workflowStage && <p className="mt-1 text-xs text-fg-subtle">{WORKFLOW_STAGE_LABEL[r.workflowStage]}</p>}
                        </td>
                        <td className="hidden py-2.5 pr-4 md:table-cell">{source}</td>
                        {showScore && <td className="hidden py-2.5 pr-4 text-right tabular-nums text-fg-muted lg:table-cell">{r.score !== null ? `${Math.round(r.score * 100)}%` : ""}</td>}
                        {showScheduled && <td className="hidden whitespace-nowrap py-2.5 pr-4 text-fg-muted sm:table-cell">{fmtDay(r)}</td>}
                        <td className="hidden whitespace-nowrap py-2.5 pr-4 text-fg-muted xl:table-cell">{fmtUpdated(r.updatedAt, tz)}</td>
                        <td className="py-2 pr-3 text-right">
                          <Link prefetch={false} href={rowHref(r.key, isOpen)} scroll={false} className={buttonClass("ghost", "sm")} aria-label={`${isOpen ? "Close" : "Open"} the details of “${r.title}”`}>
                            {isOpen ? "Close" : "Details"}
                          </Link>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-line bg-surface-muted">
                          <td colSpan={columns} className="px-1 pb-4 pt-1 sm:px-3">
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

      {/* A row opened by its address (a planner item, an alert) that the list's filters leave out. */}
      {openRow && !openOnPage && (
        <section aria-labelledby="open-h" id={rowId(openRow.key)} className="mb-8 rounded-xl border border-accent bg-surface p-4 shadow-sm">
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
