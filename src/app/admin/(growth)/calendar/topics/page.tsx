import Link from "next/link";
import { AdminHeader, Card } from "@/components/admin/ui";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { TopicEditor } from "@/components/editorial/TopicEditor";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";
import { listCandidates } from "@/lib/editorial/discovery";
import { discoveryRuns } from "@/lib/editorial/overview";
import { editorialTimeZone } from "@/lib/editorial/pipeline";

export const metadata = { title: "Topic discovery" };
export const dynamic = "force-dynamic";

/**
 * The topic lists (D-178): by what validate_calendar_topic_flow decided (validation status) and what happened next.
 * `status` / `validationStatus`: the filter on seo_topic_candidates.
 */
const TABS = [
  { id: "new", label: "New", status: "new", validationStatus: "new" },
  { id: "valid", label: "Valid", status: "new", validationStatus: "valid" },
  { id: "invalid", label: "Invalid topics", validationStatus: "invalid" },
  { id: "held", label: "Held", status: "new", validationStatus: "held" },
  { id: "failed", label: "Failed", status: "new", validationStatus: "failed" },
  { id: "scheduled", label: "On the calendar", status: "scheduled" },
  { id: "rejected", label: "Rejected", status: "rejected" },
] as const satisfies readonly { id: string; label: string; status?: string; validationStatus?: string }[];
const SOURCE_LABEL: Record<string, string> = { manual: "Added by hand", calendar: "From the calendar", x_trend: "X trend", x_search: "X search", news: "News", gsc_gap: "Search Console gap", content_idea: "Content idea", dataforseo: "DataForSEO keyword" };
/** Why a source gave nothing in a run (D-174), by source. */
const NOTE_LABEL: Record<string, string> = { x: "X", news: "News", gaps: "Search Console gaps", ideas: "Content ideas", dataforseo: "DataForSEO" };

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/** Where a routed topic's suggestion is (D-161, D-178): Content audit for an article to update, Technical SEO when articles compete. */
const routedTo = (v: { outcome?: string; routedTo?: string } | null | undefined) => (v?.routedTo === "technical" || v?.outcome === "technical" ? { href: "/admin/technical#topic-validation-h", label: "Technical SEO" } : { href: "/admin/content-audit", label: "Content audit" });

/** Editorial calendar → Topics (D-155, D-178): discovery history, and every topic by its validation status, scored and explained. */
export default async function TopicsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const tab = TABS.find((t) => t.id === sp.status) ?? TABS[0];
  const tz = editorialTimeZone();
  const [runs, topics] = await Promise.all([discoveryRuns(15), listCandidates({ status: "status" in tab ? tab.status : undefined, validationStatus: "validationStatus" in tab ? tab.validationStatus : undefined, limit: 200 })]);
  const sorted = tab.id === "valid" ? [...topics].sort((a, b) => (b.score ?? b.validationScore ?? -1) - (a.score ?? a.validationScore ?? -1)) : topics;
  return (
    <>
      <AdminHeader
        title="Topic discovery"
        description="Topics found on X, by DataForSEO, in the content sources, in Search Console and in content ideas; what validation decided and why, and how each ranked."
        actions={
          <span className="flex flex-wrap gap-2">
            <Link href={calendarSettingsHref("topic-discovery")} className={buttonClass("ghost")}>
              Discovery settings
            </Link>
            <Link href={calendarSettingsHref("topic-ranking")} className={buttonClass("secondary")}>
              Ranking
            </Link>
            <Link href={calendarSettingsHref("topic-validation")} className={buttonClass("ghost")}>
              Validation
            </Link>
          </span>
        }
      />
      <Card className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-fg">Discovery runs</h2>
          <span className="flex flex-wrap gap-2">
            <ApiButton url="/api/admin/editorial/discovery/run" label="Run discovery" followHref />
            <ApiButton url="/api/admin/editorial/validation/run" label="Run validation" confirm="Have the Editorial Strategist validate the new topics now?" followHref />
            <ApiButton url="/api/admin/editorial/selection/run" label="Run scheduling" confirm="Rank the valid topics and give the best (as many as Topic ranking → At most per run allows) calendar dates now?" followHref />
          </span>
        </div>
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
                  <Link className="underline" href={`/admin/crewai/runs/${r.runId}`}>
                    run
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <form action="/admin/calendar/topics" method="get" className="mb-4 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm font-medium text-fg">
          Status
          <select name="status" defaultValue={tab.id} className="min-h-10 rounded-md border border-line bg-surface px-3">
            {TABS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <button type="submit" className="min-h-10 rounded-md bg-accent px-4 text-sm font-semibold text-on-accent">Apply</button>
      </form>
      <Card>
        {sorted.length === 0 ? (
          <p className="text-sm text-fg-muted">No topics here.</p>
        ) : (
          <ul className="divide-y divide-line">
            {sorted.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">
                    {t.improvedTitle || t.title}
                    {t.timeSensitive && <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info-strong">news</span>}
                  </p>
                  {t.improvedTitle && t.improvedTitle !== t.title && <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">Found as: {t.title}</p>}
                  <p className="text-xs text-fg-subtle">
                    {t.validationScore !== null && `validation ${Math.round(t.validationScore * 100)}% · `}
                    {t.score === null ? "not ranked" : `rank score ${Math.round(t.score * 100)}%`} · seen {t.seenCount}× · first {when(t.firstSeenAt, tz)} · last {when(t.lastSeenAt, tz)}
                    {t.scheduledFor && ` · publishes ${when(t.scheduledFor, tz)}`}
                    {t.calendarId && (
                      <>
                        {" · "}
                        <Link className="underline" href={`/admin/calendar?phase=all#item-${t.calendarId}`}>
                          calendar entry
                        </Link>
                      </>
                    )}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {t.sources.slice(0, 6).map((s, i) => (
                      <span key={i}>
                        {i ? ", " : ""}
                        {s.url ? (
                          <a className="underline" href={s.url} target="_blank" rel="noopener noreferrer">
                            {SOURCE_LABEL[s.kind] ?? s.kind}
                            {s.publisher ? ` (${s.publisher})` : ""}
                          </a>
                        ) : (
                          `${SOURCE_LABEL[s.kind] ?? s.kind}${s.ref ? `: ${s.ref}` : ""}`
                        )}
                      </span>
                    ))}
                  </p>
                  {t.validationExplanation && <p className="text-sm text-fg">{t.validationExplanation}</p>}
                  {t.validationError && <p className="text-sm text-danger-strong">{t.validationError}</p>}
                  {t.improvedDescription && <p className="text-sm text-fg-muted">{t.improvedDescription}</p>}
                  {(t.angle || t.audience) && (
                    <p className="text-xs text-fg-muted">
                      {t.angle && <>Angle: {t.angle}</>}
                      {t.angle && t.audience && " · "}
                      {t.audience && <>For: {t.audience}</>}
                    </p>
                  )}
                  {t.validationEvidence.length > 0 && (
                    <p className="text-xs text-fg-muted">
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
                  {t.explanation && <p className="text-sm text-fg-muted">{t.explanation}</p>}
                  {t.status === "routed" && (
                    <p className="text-sm">
                      Suggested in{" "}
                      <Link className="underline" href={routedTo(t.validation).href}>
                        {routedTo(t.validation).label}
                      </Link>
                      {t.validation?.target?.path && (
                        <>
                          {" "}
                          for{" "}
                          <a className="underline" href={t.validation.target.path} target="_blank" rel="noopener noreferrer">
                            {t.validation.target.path}
                          </a>
                        </>
                      )}
                      .
                    </p>
                  )}
                  {t.validation?.research?.facts?.length ? (
                    <details className="text-xs text-fg-muted">
                      <summary className="cursor-pointer">What the research checked ({t.validation.research.facts.length})</summary>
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
                    </details>
                  ) : null}
                  {(t.status === "new" || t.status === "rejected" || t.status === "routed") && <TopicEditor id={t.id} title={t.improvedTitle || t.title} description={t.improvedDescription || t.summary} />}
                  {t.validation?.override && <p className="text-xs text-fg-subtle">Added anyway by {t.validation.override.by}{t.validation.override.reason ? `: ${t.validation.override.reason}` : ""}.</p>}
                  {t.summary && <p className="text-sm text-fg-subtle">{t.summary.slice(0, 300)}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {t.status === "new" && t.validationStatus === "valid" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "schedule" }} label="Schedule" confirm="Rank this topic and give it a calendar date now?" followHref />}
                  {t.status === "new" && t.validationStatus !== "valid" && (
                    <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "validate" }} label={t.validationStatus === "new" ? "Validate" : "Validate again"} variant="ghost" confirm="Have the Editorial Strategist validate this topic now? Nothing is scheduled." followHref />
                  )}
                  {t.status === "new" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "reject" }} label="Reject" variant="ghost" />}
                  {(t.status === "rejected" || t.status === "routed") && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "restore" }} label="Restore" variant="ghost" />}
                  {(t.status === "routed" || t.status === "rejected" || (t.status === "new" && (t.validationStatus === "held" || t.validationStatus === "failed"))) && (
                    <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "override" }} label="Add anyway" variant="ghost" confirm="Count this topic as valid and give it a calendar date now?" followHref />
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
