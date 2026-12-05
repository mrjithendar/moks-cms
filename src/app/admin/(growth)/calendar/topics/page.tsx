import Link from "next/link";
import { AdminHeader, Card } from "@/components/admin/ui";
import { CalendarViews, calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";
import { listCandidates } from "@/lib/editorial/discovery";
import { discoveryRuns } from "@/lib/editorial/overview";
import { editorialTimeZone } from "@/lib/editorial/pipeline";
import { getValidationSettings } from "@/lib/editorial/validation";

export const metadata = { title: "Topic discovery" };
export const dynamic = "force-dynamic";

const STATUSES = [
  { id: "discovered", label: "Discovered" },
  { id: "selected", label: "Selected" },
  { id: "scheduled", label: "On the calendar" },
  { id: "routed", label: "Update instead" },
  { id: "rejected", label: "Rejected" },
] as const;
const SOURCE_LABEL: Record<string, string> = { x_trend: "X trend", x_search: "X search", news: "News", gsc_gap: "Search Console gap", content_idea: "Content idea" };
/** Why a source gave nothing in a run (D-174), by source. */
const NOTE_LABEL: Record<string, string> = { x: "X", news: "News", gaps: "Search Console gaps", ideas: "Content ideas" };

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/** Where a routed topic's suggestion is (D-161): Content audit for an article to update, Technical SEO when articles compete. */
const routedTo = (outcome: string | undefined) => (outcome === "technical" ? { href: "/admin/technical#topic-validation-h", label: "Technical SEO" } : { href: "/admin/content-audit", label: "Content audit" });

/** Editorial calendar → Topics (D-155): topic discovery history, and every topic found by status, scored and explained. */
export default async function TopicsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const status = STATUSES.some((s) => s.id === sp.status) ? sp.status! : "discovered";
  const tz = editorialTimeZone();
  const [runs, topics, validation] = await Promise.all([discoveryRuns(15), listCandidates({ status, limit: 200 }), getValidationSettings()]);
  const research = validation.enabled && validation.research;
  const sorted = status === "discovered" || status === "selected" ? [...topics].sort((a, b) => (b.score ?? -1) - (a.score ?? -1)) : topics;
  return (
    <>
      <AdminHeader
        title="Topic discovery"
        description="Topics found on X, in the content sources, in Search Console and in content ideas; how each scored and why it was selected or rejected."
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
      <CalendarViews current="topics" />
      <Card className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-fg">Discovery runs</h2>
          <span className="flex flex-wrap gap-2">
            <ApiButton url="/api/admin/editorial/discovery/run" label="Run discovery" followHref />
            <ApiButton url="/api/admin/editorial/selection/run" label="Run selection" confirm="Select by your rules, have the planning crew plan each topic and add them to the calendar?" followHref />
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

      <nav aria-label="Topic status" className="mb-4 flex flex-wrap gap-1 border-b border-line">
        {STATUSES.map((s) => (
          <Link key={s.id} href={`/admin/calendar/topics?status=${s.id}`} aria-current={status === s.id ? "page" : undefined} className={`-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium ${status === s.id ? "border-accent text-fg" : "border-transparent text-fg-muted hover:text-fg"}`}>
            {s.label}
          </Link>
        ))}
      </nav>
      <Card>
        {sorted.length === 0 ? (
          <p className="text-sm text-fg-muted">No topics here.</p>
        ) : (
          <ul className="divide-y divide-line">
            {sorted.map((t) => (
              <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">
                    {t.title}
                    {t.timeSensitive && <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info-strong">news</span>}
                  </p>
                  <p className="text-xs text-fg-subtle">
                    {t.score === null ? "not scored" : `score ${Math.round(t.score * 100)}%`} · seen {t.seenCount}× · first {when(t.firstSeenAt, tz)} · last {when(t.lastSeenAt, tz)}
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
                  {t.explanation && <p className="text-sm text-fg-muted">{t.explanation}</p>}
                  {t.status === "routed" && (
                    <p className="text-sm">
                      Suggested in{" "}
                      <Link className="underline" href={routedTo(t.validation?.outcome).href}>
                        {routedTo(t.validation?.outcome).label}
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
                  {t.validation?.override && <p className="text-xs text-fg-subtle">Added anyway by {t.validation.override.by}{t.validation.override.reason ? `: ${t.validation.override.reason}` : ""}.</p>}
                  {t.summary && <p className="text-sm text-fg-subtle">{t.summary.slice(0, 300)}</p>}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {(t.status === "discovered" || t.status === "selected") && (
                    <>
                      <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "select" }} label="Select" confirm="Plan this topic and add it to the editorial calendar?" />
                      <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "reject" }} label="Reject" variant="ghost" />
                      {research && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "check" }} label="Check" variant="ghost" confirm="Have the Topic validation crew research this topic now? Nothing is planned." followHref />}
                    </>
                  )}
                  {t.status === "rejected" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "restore" }} label="Restore" variant="ghost" />}
                  {(t.status === "routed" || t.status === "rejected") && t.validation?.outcome && t.validation.outcome !== "valid" && (
                    <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "override" }} label="Add anyway" variant="ghost" confirm="Skip topic validation for this topic, plan it and add it to the editorial calendar?" followHref />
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
