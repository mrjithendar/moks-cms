import Link from "@/components/admin/AdminLink";
import { Card, PILL_TONES, Stat } from "@/components/admin/ui";
import { Empty } from "@/components/seo/ui";
import { discoveryActivity, type ActivityExecution } from "@/lib/editorial/discovery-activity";
import { ACTIVITY_PERIODS, parseActivityPeriod, sourceName, type ActivityPeriodKey, type ExecutionKind } from "@/lib/editorial/discovery-activity-policy";

/**
 * Discovery Activity (Phase 5, D-309): a self-contained section any admin page can mount, the Calendar workspace
 * first. It reads its own query keys (`activity`, `activityFrom`, `activityTo`) from the page's searchParams and keeps
 * every other key in its links, so it never clashes with the page's own filters.
 *
 *   <DiscoveryActivity query={await searchParams} basePath="/admin/calendar" timeZone={editorialTimeZone()} />
 *
 * A page rendered synchronously (as the page tests do) loads first and renders the view instead:
 *
 *   const activity = await loadDiscoveryActivity(sp);
 *   <DiscoveryActivityView data={activity} query={sp} basePath="/admin/calendar" timeZone={tz} />
 */

export const ACTIVITY_QUERY = { period: "activity", from: "activityFrom", to: "activityTo", all: "activityAll" } as const;

/** Runs listed before "Show all": an hourly flow logs about 170 a week, and drawing each with its details made the page slow. */
export const ACTIVITY_LIST_LIMIT = 24;

const KIND_WORDS: Record<ExecutionKind, string> = { succeeded: "Succeeded", failed: "Failed", skipped: "Skipped", running: "Running", cancelled: "Cancelled" };
const KIND_TONE: Record<ExecutionKind, keyof typeof PILL_TONES> = { succeeded: "success", failed: "danger", skipped: "neutral", running: "info", cancelled: "neutral" };
const TRIGGER_WORDS: Record<string, string> = { cron: "Hourly schedule", schedule: "Hourly schedule", manual: "Started by hand", mcp: "Started through MCP", event: "Started by another flow", flow: "Started by another flow" };
const SOURCE_STATUS: Record<string, string> = { succeeded: "returned topics", empty: "returned nothing", failed: "failed", skipped: "not asked" };

const n = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("en-GB"));
const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "—");

function Pill({ tone, children }: { tone: keyof typeof PILL_TONES; children: React.ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[tone]}`}>{children}</span>;
}

function hrefWith(basePath: string, query: Record<string, string | undefined>, set: Record<string, string | null>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (typeof v === "string" && !(k in set)) q.set(k, v);
  for (const [k, v] of Object.entries(set)) if (v) q.set(k, v);
  const s = q.toString();
  return `${basePath}${s ? `?${s}` : ""}#discovery-activity`;
}

function Execution({ e, tz }: { e: ActivityExecution; tz: string }) {
  const c = e.counts;
  const sources = Object.entries(e.sources);
  const notes = Object.entries(e.notes);
  return (
    <li className="py-3">
      <details>
        <summary className="grid cursor-pointer gap-2 text-sm sm:grid-cols-[9rem_6.5rem_minmax(0,1fr)_auto] sm:items-start sm:gap-3">
          <span className="font-medium text-fg">{when(e.at, tz)}</span>
          <span>
            <Pill tone={KIND_TONE[e.kind]}>{e.kind === "succeeded" && e.syncStatus === "partial" ? "Partly failed" : KIND_WORDS[e.kind]}</Pill>
          </span>
          <span className="text-fg-muted [overflow-wrap:anywhere]">{e.explanation}</span>
          <span className="whitespace-nowrap text-xs tabular-nums text-fg-subtle">
            {c.received === null ? "" : `${n(c.received)} in · ${n(c.accepted)} new · ${n(c.scheduled)} scheduled`}
          </span>
        </summary>
        <div className="mt-3 grid gap-4 rounded-lg bg-surface-muted p-4 text-sm lg:grid-cols-2">
          <dl className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] gap-x-3 gap-y-1">
            <dt className="text-fg-subtle">Execution time</dt>
            <dd className="text-fg">
              {when(e.at, tz)}
              {e.finishedAt ? ` to ${when(e.finishedAt, tz)}` : ""}
            </dd>
            <dt className="text-fg-subtle">Run ID</dt>
            <dd className="text-fg [overflow-wrap:anywhere]">{e.runId ? <Link prefetch={false} className="underline" href={`/admin/crewai/runs/${e.runId}`}>{e.runId}</Link> : "not recorded"}</dd>
            <dt className="text-fg-subtle">Source</dt>
            <dd className="text-fg">
              {TRIGGER_WORDS[e.trigger] ?? e.trigger}
              {e.actor && e.trigger !== "cron" ? ` (${e.actor})` : ""}
            </dd>
            <dt className="text-fg-subtle">Topics received</dt>
            <dd className="tabular-nums text-fg">{n(c.received)}</dd>
            <dt className="text-fg-subtle" title="Stored as new topics and sent to validation">Accepted</dt>
            <dd className="tabular-nums text-fg">{n(c.accepted)}</dd>
            <dt className="text-fg-subtle" title="Exact and semantic duplicates in the run, and topics seen in an earlier run">Merged</dt>
            <dd className="tabular-nums text-fg">{n(c.merged)}</dd>
            <dt className="text-fg-subtle" title="No usable title, no search demand, already covered, or turned down by validation or a person">Rejected</dt>
            <dd className="tabular-nums text-fg">{n(c.rejected)}</dd>
            <dt className="text-fg-subtle">Scheduled</dt>
            <dd className="tabular-nums text-fg">{n(c.scheduled)}</dd>
            {(e.pendingValidation > 0 || e.validWaiting > 0) && (
              <>
                <dt className="text-fg-subtle">Handed on</dt>
                <dd className="text-fg">{e.pendingValidation > 0 ? `${n(e.pendingValidation)} topics to validation` : `${n(e.validWaiting)} valid topics to scheduling`}</dd>
              </>
            )}
            <dt className="text-fg-subtle">Next execution</dt>
            <dd className="text-fg">{e.nextRunAt ? when(e.nextRunAt, tz) : "see Next eligible run above"}</dd>
          </dl>
          <div>
            <p className="mb-1 font-medium text-fg">Source availability</p>
            {sources.length ? (
              <ul className="space-y-1 text-fg-muted">
                {sources.map(([k, s]) => (
                  <li key={k} className="[overflow-wrap:anywhere]">
                    <span className="text-fg">{sourceName(k)}</span>: {SOURCE_STATUS[s.status] ?? s.status}
                    {s.found ? ` (${n(s.found)})` : ""}
                    {s.error ? `: ${s.error}` : s.note ? `: ${s.note}` : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-fg-muted">No source was asked.</p>
            )}
            {notes.length > 0 && (
              <>
                <p className="mb-1 mt-3 font-medium text-fg">Why sources were not asked</p>
                <ul className="space-y-1 text-fg-muted">
                  {notes.map(([k, v]) => (
                    <li key={k} className="[overflow-wrap:anywhere]">
                      <span className="text-fg">{sourceName(k)}</span>: {v}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {e.error && (
              <>
                <p className="mb-1 mt-3 font-medium text-fg">Error details</p>
                <p className="text-danger [overflow-wrap:anywhere]">{e.error}</p>
              </>
            )}
          </div>
        </div>
      </details>
    </li>
  );
}

export type DiscoveryActivityData = { period: ReturnType<typeof parseActivityPeriod>; activity: Awaited<ReturnType<typeof discoveryActivity>> };

/** Reads the section's period from the page's query and loads its records. Pages await this, then render the view. */
export async function loadDiscoveryActivity(query: Record<string, string | undefined>, now = new Date()): Promise<DiscoveryActivityData> {
  const period = parseActivityPeriod({ period: query[ACTIVITY_QUERY.period], from: query[ACTIVITY_QUERY.from], to: query[ACTIVITY_QUERY.to] }, now);
  return { period, activity: await discoveryActivity({ from: period.from, to: period.to, now }) };
}

/** Loads and renders the section in one step, for a page that mounts it as an async server component. */
export async function DiscoveryActivity({ query, basePath, timeZone, now = new Date() }: { query: Record<string, string | undefined>; basePath: string; timeZone: string; now?: Date }) {
  return <DiscoveryActivityView data={await loadDiscoveryActivity(query, now)} query={query} basePath={basePath} timeZone={timeZone} />;
}

/** The section: period picker, the period's recorded numbers, when a source is next due, and the run history. */
export function DiscoveryActivityView({ data, query, basePath, timeZone }: { data: DiscoveryActivityData; query: Record<string, string | undefined>; basePath: string; timeZone: string }) {
  const { period, activity: a } = data;
  const t = a.totals;
  const keep = Object.entries(query).filter(([k, v]) => typeof v === "string" && !(Object.values(ACTIVITY_QUERY) as string[]).includes(k));
  const shown = query[ACTIVITY_QUERY.all] === "1" ? a.executions : a.executions.slice(0, ACTIVITY_LIST_LIMIT);

  return (
    <section id="discovery-activity" aria-labelledby="discovery-activity-h" className="mb-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="discovery-activity-h" className="text-base font-semibold text-fg">
          Discovery activity <span className="text-sm font-normal text-fg-muted">({period.label.toLowerCase()})</span>
        </h2>
        <p className="text-sm text-fg-muted">
          Next eligible run:{" "}
          {!a.next.enabled
            ? "none, topic discovery is switched off"
            : a.next.dueNow
              ? `the next hourly run (${a.next.sources.map(sourceName).join(", ")} due now)`
              : a.next.at
                ? `${when(a.next.at, timeZone)} (${a.next.sources.map(sourceName).join(", ")})`
                : "none, no source has an interval"}
        </p>
      </div>

      <div className="mb-4 flex flex-wrap items-end gap-2 text-sm">
        {(Object.keys(ACTIVITY_PERIODS) as ActivityPeriodKey[])
          .filter((k) => k !== "custom")
          .map((k) => (
            <Link prefetch={false} key={k} href={hrefWith(basePath, query, { [ACTIVITY_QUERY.period]: k, [ACTIVITY_QUERY.from]: null, [ACTIVITY_QUERY.to]: null, [ACTIVITY_QUERY.all]: null })} aria-current={k === period.key ? "page" : undefined} className={`rounded-full border px-3 py-1 ${k === period.key ? "border-accent text-fg" : "border-line text-fg-muted hover:text-fg"}`}>
              {ACTIVITY_PERIODS[k]}
            </Link>
          ))}
        <form method="get" action={`${basePath}#discovery-activity`} className={`flex flex-wrap items-end gap-2 rounded-full border px-3 py-1 ${period.key === "custom" ? "border-accent" : "border-line"}`}>
          {keep.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <input type="hidden" name={ACTIVITY_QUERY.period} value="custom" />
          <label className="flex items-center gap-1 text-fg-muted">
            From <input type="date" name={ACTIVITY_QUERY.from} required defaultValue={period.fromDay ?? undefined} className="rounded border border-line bg-surface px-1 text-fg" />
          </label>
          <label className="flex items-center gap-1 text-fg-muted">
            To <input type="date" name={ACTIVITY_QUERY.to} defaultValue={period.toDay ?? undefined} className="rounded border border-line bg-surface px-1 text-fg" />
          </label>
          <button type="submit" className="text-fg underline">
            Custom range
          </button>
        </form>
      </div>

      <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Discovery executions" value={n(t.executions)} hint={`${n(t.succeeded)} successful${t.partial ? ` (${n(t.partial)} partly)` : ""}, ${n(t.failed)} failed, ${n(t.skipped)} skipped${t.running ? `, ${n(t.running)} running` : ""}${t.cancelled ? `, ${n(t.cancelled)} cancelled` : ""}`} />
        <Stat label="Raw topics" value={n(t.raw)} hint={`${n(t.created)} new after ${n(t.exactDuplicates)} exact and ${n(t.semanticDuplicates)} semantic duplicates, ${n(t.seenBefore)} seen before, ${n(t.alreadyCovered)} previously covered`} />
        <Stat label="Valid topics" value={n(t.valid)} hint={`${n(t.irrelevant)} irrelevant, ${n(t.invalid)} invalid; ${n(t.onCalendar)} of the period's topics added to the calendar`} />
        <Stat label="Scheduled in the period" value={n(t.scheduledInPeriod)} hint={`${n(t.backlogNow)} valid topics in the remaining backlog now`} />
      </div>

      <Card>
        {a.executions.length ? (
          <>
            <p className="mb-1 text-sm text-fg-muted">Every run, newest first. Open one for its sources, counts and errors.</p>
            {a.truncated && <p className="mb-1 text-sm text-fg-subtle">Only the newest 1,000 runs of this period are listed.</p>}
            <ul className="divide-y divide-line">
              {shown.map((e) => (
                <Execution key={`${e.at}-${e.runId}`} e={e} tz={timeZone} />
              ))}
            </ul>
            {shown.length < a.executions.length && (
              <p className="mt-2 text-sm">
                <Link prefetch={false} className="underline" href={hrefWith(basePath, query, { [ACTIVITY_QUERY.all]: "1" })}>
                  Show all {n(a.executions.length)} runs
                </Link>
              </p>
            )}
          </>
        ) : (
          <Empty>No discovery run in this period.</Empty>
        )}
      </Card>
    </section>
  );
}
