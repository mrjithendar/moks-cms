import Link from "@/components/admin/AdminLink";
import { Card, PILL_TONES, Stat } from "@/components/admin/ui";
import { Empty } from "@/components/seo/ui";
import { DISCOVERY_KEYS } from "@/lib/editorial/calendar-address-keys";
import { discoveryActivity, resolveDiscoveryScope, type ActivityExecution, type DiscoveryScope } from "@/lib/editorial/discovery-activity";
import { DISCOVERY_PERIOD_CHOICES, LATEST_RUNS, MAX_CUSTOM_DAYS, parseDiscoveryPeriod, sourceName, type DiscoveryPeriodChoice, type DiscoveryPeriodKey, type ExecutionKind } from "@/lib/editorial/discovery-activity-policy";

/**
 * Discovery Activity (Phase 5, D-309) on Calendar → Discovery. The page has one period (DiscoveryPeriodFilter, keys
 * `dperiod`, `dfrom`, `dto`), which this section, the Discovery funnel and its Runs table all read: "Latest 10" by
 * default, or a date period. Links keep every other key of the address.
 *
 *   const period = discoveryPeriodOf(query, now, tz);
 *   const scope = await resolveDiscoveryScope(period, now);
 *   const activity = await loadDiscoveryActivity(query, { now, timeZone: tz, period, scope });
 *   <DiscoveryPeriodFilter period={period} query={query} basePath="/admin/calendar/discovery" />
 *   <DiscoveryActivityView data={activity} query={query} basePath="/admin/calendar/discovery" timeZone={tz} />
 */

export const ACTIVITY_QUERY = { period: DISCOVERY_KEYS.period, from: DISCOVERY_KEYS.from, to: DISCOVERY_KEYS.to, all: DISCOVERY_KEYS.all } as const;

/** Runs listed before "Show all" for a date period: an hourly flow logs about 170 a week, and drawing each with its details made the page slow. */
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

function hrefWith(basePath: string, query: Record<string, string | undefined>, set: Record<string, string | null>, hash = "#discovery-activity") {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (typeof v === "string" && !(k in set)) q.set(k, v);
  for (const [k, v] of Object.entries(set)) if (v) q.set(k, v);
  const s = q.toString();
  return `${basePath}${s ? `?${s}` : ""}${hash}`;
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
                <dd className="text-fg">
                  {e.pendingValidation > 0 ? `${n(e.pendingValidation)} topics to validation` : `${n(e.validWaiting)} valid topics to scheduling`}
                  {/* D-322: the names, as recorded on the run (runs from before list only the number). */}
                  {e.handedOn && e.handedOn.length > 0 && (
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-fg-muted" data-handed-on="">
                      {e.handedOn.map((t, i) => (
                        <li key={i} className="[overflow-wrap:anywhere]">
                          {t}
                        </li>
                      ))}
                    </ul>
                  )}
                </dd>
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

/** The page's one period from its query (`dperiod`, `dfrom`, `dto`), days counted in `timeZone`. */
export const discoveryPeriodOf = (query: Record<string, string | undefined>, now: Date, timeZone: string) =>
  parseDiscoveryPeriod({ period: query[DISCOVERY_KEYS.period], from: query[DISCOVERY_KEYS.from], to: query[DISCOVERY_KEYS.to] }, now, timeZone);

export type DiscoveryActivityData = { period: DiscoveryPeriodChoice; scope: DiscoveryScope; activity: Awaited<ReturnType<typeof discoveryActivity>> };

/**
 * Reads the page's period from its query and loads this section's records. Pages await this, then render the view;
 * the Discovery page passes the period and scope it shares with the funnel.
 */
export async function loadDiscoveryActivity(
  query: Record<string, string | undefined>,
  opts: { now?: Date; timeZone?: string; period?: DiscoveryPeriodChoice; scope?: DiscoveryScope } = {},
): Promise<DiscoveryActivityData> {
  const now = opts.now ?? new Date();
  const period = opts.period ?? discoveryPeriodOf(query, now, opts.timeZone ?? "UTC");
  const scope = opts.scope ?? (await resolveDiscoveryScope(period, now));
  return { period, scope, activity: await discoveryActivity({ from: scope.from, to: scope.to, now, limit: scope.latest }) };
}

/** Loads and renders the section in one step, for a page that mounts it as an async server component. */
export async function DiscoveryActivity({ query, basePath, timeZone, now = new Date() }: { query: Record<string, string | undefined>; basePath: string; timeZone: string; now?: Date }) {
  return <DiscoveryActivityView data={await loadDiscoveryActivity(query, { now, timeZone })} query={query} basePath={basePath} timeZone={timeZone} />;
}

/**
 * The Discovery page's one period, above Discovery activity and the funnel: Latest 10, Today, This week, Last week,
 * This month, Last month, or a custom range of days. Changing it closes a selected run and a "Show all" list.
 */
export function DiscoveryPeriodFilter({ period, query, basePath }: { period: DiscoveryPeriodChoice; query: Record<string, string | undefined>; basePath: string }) {
  const own = Object.values(DISCOVERY_KEYS) as string[];
  const keep = Object.entries(query).filter((e): e is [string, string] => typeof e[1] === "string" && !own.includes(e[0]));
  const reset = { [DISCOVERY_KEYS.period]: null, [DISCOVERY_KEYS.from]: null, [DISCOVERY_KEYS.to]: null, [DISCOVERY_KEYS.all]: null, [DISCOVERY_KEYS.run]: null };
  return (
    <section id="discovery-period" aria-labelledby="discovery-period-h" className="mb-6 scroll-mt-24 rounded-xl border border-line bg-surface p-4">
      <h2 id="discovery-period-h" className="mb-2 text-sm font-semibold text-fg">
        Period <span className="font-normal text-fg-muted">(for Discovery activity, the Discovery funnel and Runs below)</span>
      </h2>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {(Object.keys(DISCOVERY_PERIOD_CHOICES) as DiscoveryPeriodKey[])
          .filter((k) => k !== "custom")
          .map((k) => (
            <Link prefetch={false} key={k} href={hrefWith(basePath, query, { ...reset, [DISCOVERY_KEYS.period]: k === "latest" ? null : k }, "#discovery-period")} aria-current={k === period.key ? "page" : undefined} className={`rounded-full border px-3 py-1 ${k === period.key ? "border-accent text-fg" : "border-line text-fg-muted hover:text-fg"}`}>
              {DISCOVERY_PERIOD_CHOICES[k]}
            </Link>
          ))}
      </div>
      <form method="get" action={`${basePath}#discovery-period`} className={`mt-3 flex flex-wrap items-end gap-3 rounded-lg border px-3 py-2 text-sm ${period.key === "custom" ? "border-accent" : "border-line"}`}>
        {keep.map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <input type="hidden" name={DISCOVERY_KEYS.period} value="custom" />
        <span className="font-medium text-fg">Custom range</span>
        <label className="flex items-center gap-1 text-fg-muted">
          From <input type="date" name={DISCOVERY_KEYS.from} required defaultValue={period.fromDay ?? undefined} className="rounded border border-line bg-surface px-1 text-fg" />
        </label>
        <label className="flex items-center gap-1 text-fg-muted">
          To <input type="date" name={DISCOVERY_KEYS.to} defaultValue={period.toDay ?? undefined} className="rounded border border-line bg-surface px-1 text-fg" />
        </label>
        <button type="submit" className="rounded-full border border-line px-3 py-1 text-fg hover:border-accent">
          Show range
        </button>
      </form>
      <p className="mt-2 text-xs text-fg-subtle">
        Showing: {period.label}. {DISCOVERY_PERIOD_CHOICES.latest} is the {LATEST_RUNS} newest runs, whatever their date; the other periods count days in {period.timeZone} time, and a week starts on Monday. A custom range covers at most {MAX_CUSTOM_DAYS} days.
      </p>
    </section>
  );
}

/** The section: the period's recorded numbers, when a source is next due, and the run history. */
export function DiscoveryActivityView({ data, query, basePath, timeZone }: { data: DiscoveryActivityData; query: Record<string, string | undefined>; basePath: string; timeZone: string }) {
  const { period, scope, activity: a } = data;
  const t = a.totals;
  const latest = scope.latest !== null;
  const shown = latest || query[ACTIVITY_QUERY.all] === "1" ? a.executions : a.executions.slice(0, ACTIVITY_LIST_LIMIT);

  return (
    <section id="discovery-activity" aria-labelledby="discovery-activity-h" className="mb-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="discovery-activity-h" className="text-base font-semibold text-fg">
          Discovery activity <span className="text-sm font-normal text-fg-muted">({period.label})</span>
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

      <div className="mb-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Discovery executions" value={n(t.executions)} hint={`${n(t.succeeded)} successful${t.partial ? ` (${n(t.partial)} partly)` : ""}, ${n(t.failed)} failed, ${n(t.skipped)} skipped${t.running ? `, ${n(t.running)} running` : ""}${t.cancelled ? `, ${n(t.cancelled)} cancelled` : ""}`} />
        <Stat label="Raw topics" value={n(t.raw)} hint={`${n(t.created)} new after ${n(t.exactDuplicates)} exact and ${n(t.semanticDuplicates)} semantic duplicates, ${n(t.seenBefore)} seen before, ${n(t.alreadyCovered)} previously covered`} />
        <Stat label="Valid topics" value={n(t.valid)} hint={`${n(t.irrelevant)} irrelevant, ${n(t.invalid)} invalid; ${n(t.onCalendar)} of the period's topics added to the calendar`} />
        <Stat
          label={latest ? "Scheduled since the oldest of these runs" : "Scheduled in the period"}
          value={n(t.scheduledInPeriod)}
          hint={`Topics the scheduling runs gave dates${latest && a.executions.length ? ` since ${when(a.from, timeZone)}` : ""}; ${n(t.backlogNow)} valid topics in the remaining backlog now`}
        />
      </div>

      <Card>
        {a.executions.length ? (
          <>
            <p className="mb-1 text-sm text-fg-muted">{latest ? `The ${n(a.executions.length)} newest runs` : "Every run of the period"}, newest first. Open one for its sources, counts and errors.</p>
            {a.truncated && <p className="mb-1 text-sm text-fg-subtle">Only the newest 1,000 runs of this period are listed.</p>}
            <ul className="divide-y divide-line">
              {shown.map((e) => (
                <Execution key={`${e.at}-${e.runId}`} e={e} tz={timeZone} />
              ))}
            </ul>
            {!latest && shown.length < a.executions.length && (
              <p className="mt-2 text-sm">
                <Link prefetch={false} className="underline" href={hrefWith(basePath, query, { [ACTIVITY_QUERY.all]: "1" })}>
                  Show all {n(a.executions.length)} runs
                </Link>
              </p>
            )}
          </>
        ) : (
          <Empty>{latest ? "No discovery run on record yet." : "No discovery run in this period."}</Empty>
        )}
      </Card>
    </section>
  );
}
