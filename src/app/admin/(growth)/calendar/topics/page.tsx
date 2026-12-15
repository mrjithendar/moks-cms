import Link from "next/link";
import { AdminHeader, Card, PILL_TONES } from "@/components/admin/ui";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { TopicBulkBar } from "@/components/editorial/TopicBulkBar";
import { TopicEditor } from "@/components/editorial/TopicEditor";
import { TopicDelete, TopicRegenerate, TopicSchedule } from "@/components/editorial/TopicRowActions";
import { ApiButton } from "@/components/seo/ApiButton";
import { NewCalendarItem } from "@/components/seo/NewCalendarItem";
import { buttonClass } from "@/components/ui/form";
import { getCategories } from "@/lib/categories";
import { linkedValidatable } from "@/lib/editorial/calendar-topics";
import { discoveryRuns } from "@/lib/editorial/overview";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { TopicStatusSelect } from "@/components/editorial/TopicStatusSelect";
import { listTopics, shownTitle, STAGE_LABELS, TOPIC_FILTERS, TOPIC_SORTS, topicFilter, type TopicFilterId, type TopicRow, type TopicSort } from "@/lib/editorial/topic-lifecycle";
import { istToday } from "@/lib/seo-intel/calendar";
import { personsTopic, suggestedTitle } from "@/lib/editorial/titles";
import { TOPIC_SOURCE_LABEL, topicSourceKey } from "@/lib/editorial/source-labels";
import { isDay } from "@/lib/seo-intel/sqlutil";

export const metadata = { title: "Topics" };
export const dynamic = "force-dynamic";

const SOURCE_LABEL = TOPIC_SOURCE_LABEL;
/** Why a source gave nothing in a run (D-174), by source. */
const NOTE_LABEL: Record<string, string> = { x: "X", news: "News", gaps: "Search Console gaps", ideas: "Content ideas", dataforseo: "DataForSEO" };
const PAGE_SIZE = 50;

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/** Where a routed topic's suggestion is (D-161, D-178): Content audit for an article to update, Technical SEO when articles compete. */
const routedTo = (v: { outcome?: string; routedTo?: string } | null | undefined) => (v?.routedTo === "technical" || v?.outcome === "technical" ? { href: "/admin/technical#topic-validation-h", label: "Technical SEO" } : { href: "/admin/content-audit", label: "Content audit" });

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

function StagePill({ t }: { t: TopicRow }) {
  const s = STAGE_LABELS[t.stage];
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[s.tone]}`}>{s.label}</span>;
}

/** One topic: a compact line (title, stage, the facts that matter) with its actions; the rest opens under Details. */
function TopicItem({ t, tz, today, categories }: { t: TopicRow; tz: string; today: string; categories: { slug: string; label: string }[] }) {
  // D-280 (KAN-118): one title, the same as Calendar and the post; the validator's other words only under Details.
  const title = shownTitle(t);
  const suggested = suggestedTitle(t, title);
  const cal = t.calendar && t.calendar.status !== "dropped" ? t.calendar : null;
  const editable = t.status === "new" || t.status === "rejected" || t.status === "routed";
  const keyword = t.keywords[0] ?? "";
  const facts = [
    t.validationScore !== null ? `validation ${Math.round(t.validationScore * 100)}%` : null,
    t.score !== null ? `rank score ${Math.round(t.score * 100)}%` : null,
    keyword ? `keyword “${keyword}”` : null,
    cal?.category ?? t.category,
    `seen ${t.seenCount}×`,
    `first ${when(t.firstSeenAt, tz)}`,
    cal?.targetDate ? `publishes ${cal.targetDate}${cal.targetTime ? ` ${cal.targetTime}` : ""}` : t.scheduledFor ? `publishes ${when(t.scheduledFor, tz)}` : null,
  ].filter(Boolean);
  const reviewHref = cal?.reviewDraftId ? `/admin/review/${cal.reviewDraftId}` : cal?.postId && (t.stage === "review" || t.stage === "checks_failed") ? `/admin/posts/${cal.postId}` : null;
  return (
    <li id={`topic-${t.id}`} className="flex gap-3 py-3">
      <input type="checkbox" name="topic" value={t.id} aria-label={`Select “${title}”`} className="mt-1.5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <StagePill t={t} />
          <p className="min-w-0 text-sm font-medium text-fg [overflow-wrap:anywhere]">
            {title}
            {t.timeSensitive && <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info">news</span>}
          </p>
        </div>
        <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">
          {facts.join(" · ")}
          {cal && (
            <>
              {" · "}
              <Link className="underline" href={`/admin/calendar?phase=all#item-${cal.id}`}>
                calendar entry
              </Link>
            </>
          )}
          {cal?.postId && (
            <>
              {" · "}
              <Link className="underline" href={`/admin/posts/${cal.postId}`}>
                post
              </Link>
            </>
          )}
        </p>
        {(t.stage === "draft_failed" || t.stage === "checks_failed") && cal?.pipelineNote && <p className="text-sm text-danger-strong [overflow-wrap:anywhere]">{cal.pipelineNote}</p>}
        {(t.stage === "invalid" || t.stage === "failed" || t.stage === "held") && (t.validationExplanation || t.validationError) && <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">{t.validationError ?? t.validationExplanation}</p>}
        {t.status === "routed" && (
          <p className="text-sm">
            Suggested in{" "}
            <Link className="underline" href={routedTo(t.validation).href}>
              {routedTo(t.validation).label}
            </Link>
            {t.validation?.target?.path && (
              <>
                {" "}for{" "}
                <a className="underline" href={t.validation.target.path} target="_blank" rel="noopener noreferrer">
                  {t.validation.target.path}
                </a>
              </>
            )}
            .
          </p>
        )}

        <div className="flex flex-wrap items-start gap-2">
          {reviewHref && (
            <Link className={buttonClass("primary", "sm")} href={reviewHref}>
              Open review
            </Link>
          )}
          {t.status === "new" && t.validationStatus === "valid" && !t.calendarId && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "schedule" }} label="Schedule" confirm="Rank this topic and give it a calendar date now?" followHref />}
          {t.status === "new" && t.validationStatus !== "valid" && (
            <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "validate" }} label={t.validationStatus === "new" ? "Validate" : "Validate again"} variant="secondary" confirm="Have the Editorial Strategist validate this topic now? Nothing is scheduled." followHref />
          )}
          {linkedValidatable(t) && (
            <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "validate" }} label="Validate" variant="secondary" confirm="This topic went on the calendar without being validated. Take it off the calendar and have the Editorial Strategist validate it now? Valid, it comes back on its date (or the next free slot) and is drafted." followHref />
          )}
          {t.status === "new" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "reject" }} label="Reject" variant="ghost" />}
          {(t.status === "rejected" || t.status === "routed" || t.stage === "removed") && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "restore" }} label="Restore" variant="ghost" />}
          {(t.status === "routed" || t.status === "rejected" || (t.status === "new" && (t.validationStatus === "held" || t.validationStatus === "failed"))) && (
            <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "override" }} label="Add anyway" variant="ghost" confirm="Count this topic as valid and give it a calendar date now?" followHref />
          )}
          {t.stage === "published" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "archive" }} label="Archive" variant="ghost" confirm="Archive this topic? Its article stays live; the topic moves to Status → Archived." />}
          {t.stage === "archived" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "unarchive" }} label="Unarchive" variant="ghost" />}
          {t.stage !== "trashed" && <TopicDelete id={t.id} onCalendar={Boolean(cal)} published={t.stage === "published" || t.stage === "archived"} />}
          {t.stage === "trashed" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "untrash" }} label="Restore" variant="secondary" />}
          {t.stage === "trashed" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "delete_forever" }} label="Delete forever" variant="ghost" confirm="Delete this topic for good? Its calendar entry and its article (in the trash) are deleted for good too. This cannot be undone." />}
        </div>
        {cal && t.stage !== "published" && t.stage !== "archived" && t.stage !== "trashed" && (
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <TopicSchedule calendarId={cal.id} date={cal.targetDate} time={cal.targetTime} today={today} />
            {/* D-223: the crew never writes or rewrites an article pushed from Git. */}
            {!t.sources.some((src) => topicSourceKey(src) === "git") && <TopicRegenerate calendarId={cal.id} hasDraft={Boolean(cal.postId) && t.stage !== "planned"} />}
          </div>
        )}
        {editable && <TopicEditor id={t.id} title={title} description={t.improvedDescription || t.summary} keyword={keyword} category={t.category ?? ""} angle={t.angle ?? ""} categories={categories} />}

        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer">Details</summary>
          <div className="mt-1 space-y-1">
            {suggested && <p className="[overflow-wrap:anywhere]">Suggested title: {suggested}</p>}
            {!personsTopic(t) && t.title !== title && <p className="[overflow-wrap:anywhere]">Found as: {t.title}</p>}
            {t.sources.length > 0 && (
              <p className="[overflow-wrap:anywhere]">
                Sources:{" "}
                {t.sources.slice(0, 6).map((s, i) => (
                  <span key={i}>
                    {i ? ", " : ""}
                    {s.url ? (
                      <a className="underline" href={s.url} target="_blank" rel="noopener noreferrer">
                        {SOURCE_LABEL[topicSourceKey(s)] ?? s.kind}
                        {s.publisher ? ` (${s.publisher})` : ""}
                      </a>
                    ) : (
                      topicSourceKey(s) === "git" ? SOURCE_LABEL.git : `${SOURCE_LABEL[s.kind] ?? s.kind}${s.ref ? `: ${s.ref}` : ""}`
                    )}
                  </span>
                ))}
              </p>
            )}
            {t.validationExplanation && <p className="text-sm text-fg">{t.validationExplanation}</p>}
            {t.improvedDescription && <p className="text-sm">{t.improvedDescription}</p>}
            {(t.angle || t.audience) && (
              <p>
                {t.angle && <>Angle: {t.angle}</>}
                {t.angle && t.audience && " · "}
                {t.audience && <>For: {t.audience}</>}
              </p>
            )}
            {t.validationEvidence.length > 0 && (
              <p className="[overflow-wrap:anywhere]">
                Evidence:{" "}
                {t.validationEvidence.slice(0, 6).map((e, i) => (
                  <span key={e.url}>
                    {i ? ", " : ""}
                    <a className="underline" href={e.url} target="_blank" rel="noopener noreferrer">
                      {e.title || new URL(e.url).hostname}
                    </a>
                  </span>
                ))}
              </p>
            )}
            {t.explanation && <p>{t.explanation}</p>}
            {t.validation?.research?.facts?.length ? (
              <div>
                <p className="font-medium">What the research checked ({t.validation.research.facts.length})</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {t.validation.research.facts.map((f, i) => (
                    <li key={i} className="[overflow-wrap:anywhere]">{f}</li>
                  ))}
                  {(t.validation.research.caveats ?? []).map((f, i) => (
                    <li key={`c${i}`} className="[overflow-wrap:anywhere]">To check: {f}</li>
                  ))}
                </ul>
                {t.validation.research.runId && (
                  <Link className="underline" href={`/admin/crewai/runs/${t.validation.research.runId}`}>
                    research run
                  </Link>
                )}
              </div>
            ) : null}
            {t.validation?.override && <p>Added anyway by {t.validation.override.by}{t.validation.override.reason ? `: ${t.validation.override.reason}` : ""}.</p>}
            {t.summary && <p className="[overflow-wrap:anywhere]">{t.summary.slice(0, 300)}</p>}
            <p>Last seen {when(t.lastSeenAt, tz)}.</p>
          </div>
        </details>
      </div>
    </li>
  );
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
