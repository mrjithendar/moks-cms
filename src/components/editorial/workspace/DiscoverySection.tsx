import Link from "@/components/admin/AdminLink";
import { Card, PILL_TONES, Stat, Table, td, th } from "@/components/admin/ui";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { Empty } from "@/components/seo/ui";
import { discoveryDashboard, type FunnelRun } from "@/lib/editorial/discovery-funnel";
import { resolveDiscoveryScope, type DiscoveryScope } from "@/lib/editorial/discovery-activity";
import { parseDiscoveryPeriod, type DiscoveryPeriodChoice } from "@/lib/editorial/discovery-activity-policy";
import { ARCHITECTURE, FUNNEL_STEPS, OUTCOME_BUCKETS, reconcile, type DiscoveryFunnel, type OutcomeBucket, type ReasonGroup } from "@/lib/editorial/discovery-funnel-policy";
import { calendarSectionHref, DISCOVERY_KEYS, keepOf } from "@/lib/editorial/calendar-address-keys";

export const metadata = { title: "Topic discovery" };
export const dynamic = "force-dynamic";

const SOURCE_NAMES: Record<string, string> = { x: "X", dataforseo: "DataForSEO", news: "Content sources", gsc: "Search Console gaps", ideas: "Content ideas" };
const STATE_WORDS = { live: "Live", partial: "Partly", missing: "Not connected" } as const;
const STATE_TONE = { live: "success", partial: "warning", missing: "neutral" } as const;
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url.slice(0, 60);
  }
};
const RUN_ID = /^[0-9A-Za-z:_.+-]{1,100}$/;

const n = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("en-GB"));
const pct = (v: number, of: number) => (of > 0 ? `${Math.round((v / of) * 100)}%` : "");
const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "never");

function Pill({ tone, children }: { tone: keyof typeof PILL_TONES; children: React.ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[tone]}`}>{children}</span>;
}

/** Raw → each step → new topics, as bars against the raw count. */
function FunnelBars({ f, label }: { f: DiscoveryFunnel; label: string }) {
  if (!f.raw) return <Empty>No candidates in {label.toLowerCase()}.</Empty>;
  const { unaccounted } = reconcile(f);
  const rows = [{ key: "raw", label: "Raw topics discovered", help: "Every candidate the sources returned.", value: f.raw }, ...FUNNEL_STEPS.map((s) => ({ key: s.key, label: s.label, help: s.help, value: Number(f[s.key]) }))];
  return (
    <div>
      <ul className="space-y-2" aria-label={label}>
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)_5.5rem] items-center gap-3 text-sm" title={r.help}>
            <span className={r.key === "raw" || r.key === "created" ? "font-medium text-fg" : "text-fg-muted"}>{r.label}</span>
            <span className="h-2.5 rounded-full bg-surface-sunken" aria-hidden="true">
              <span className={`block h-2.5 rounded-full ${r.key === "created" ? "bg-success" : "bg-accent"}`} style={{ width: `${Math.max(r.value ? 2 : 0, (r.value / f.raw) * 100)}%` }} />
            </span>
            <span className="text-right tabular-nums text-fg">
              {n(r.value)} <span className="text-xs text-fg-subtle">{r.key === "raw" ? "" : pct(r.value, f.raw)}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className={`mt-3 text-xs ${unaccounted ? "text-danger" : "text-fg-subtle"}`}>
        {unaccounted ? `${n(Math.abs(unaccounted))} candidates are ${unaccounted > 0 ? "not accounted for" : "counted twice"}: the steps do not add up to the raw count.` : "Every raw candidate is in exactly one step."}
        {f.mergedIntoOpen > 0 && ` ${n(f.mergedIntoOpen)} of the topics seen before were matched by meaning to an open topic.`}
      </p>
    </div>
  );
}

/** Where the new topics are now, from validation to the calendar. */
function Outcomes({ outcomes, created, valid }: { outcomes: Record<OutcomeBucket, number>; created: number; valid: number }) {
  const total = Object.values(outcomes).reduce((a, b) => a + b, 0);
  if (!total) return <Empty>No new topics to follow yet.</Empty>;
  return (
    <div>
      <p className="mb-3 text-sm text-fg-muted">
        {n(total)} new {total === 1 ? "topic" : "topics"} on record{created !== total ? ` (the runs reported ${n(created)})` : ""}. {n(valid)} passed validation.
      </p>
      <ul className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {OUTCOME_BUCKETS.map((b) => (
          <li key={b.key} className="flex justify-between gap-3 border-b border-line py-1" title={b.help}>
            <span className="text-fg-muted">{b.label}</span>
            <span className="tabular-nums text-fg">
              {n(outcomes[b.key])} <span className="text-xs text-fg-subtle">{pct(outcomes[b.key], total)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Reasons({ reasons }: { reasons: ReasonGroup[] }) {
  if (!reasons.length) return <Empty>No topic was turned down by validation.</Empty>;
  return (
    <ul className="divide-y divide-line">
      {reasons.map((g) => (
        <li key={g.key} className="py-3">
          <details>
            <summary className="flex cursor-pointer justify-between gap-3 text-sm">
              <span className="font-medium text-fg">{g.label}</span>
              <span className="tabular-nums text-fg">{n(g.count)}</span>
            </summary>
            <ul className="mt-2 space-y-2 text-sm">
              {g.examples.map((e) => (
                <li key={e.id} className="rounded-lg bg-surface-muted p-3">
                  <Link className="font-medium text-fg underline" href={`/admin/calendar?status=all&q=${encodeURIComponent(e.title.slice(0, 80))}`}>
                    {e.title}
                  </Link>
                  {e.explanation && <p className="mt-1 text-fg-muted [overflow-wrap:anywhere]">{e.explanation}</p>}
                  {e.evidence.length > 0 && (
                    <p className="mt-1 text-xs text-fg-subtle">
                      Evidence:{" "}
                      {e.evidence.map((ev, i) => (
                        <span key={ev.url}>
                          {i > 0 && ", "}
                          <a className="underline [overflow-wrap:anywhere]" href={ev.url} rel="noopener noreferrer nofollow" target="_blank">
                            {ev.title || hostOf(ev.url)}
                          </a>
                        </span>
                      ))}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  );
}


/** A link to one run of the funnel (or none), keeping the page's period and other keys. */
function runHref(keep: Record<string, string>, runId: string | null, showAll = false) {
  return calendarSectionHref(runId ? "run" : "discovery", keep, { [DISCOVERY_KEYS.run]: runId, [DISCOVERY_KEYS.all]: showAll ? "1" : null });
}

/** Runs in the funnel table before "Show all" for a date period: the hourly flow logs about 170 a week. */
export const RUNS_TABLE_LIMIT = 24;

function RunsTable({ runs: all, tz, keep, showAll }: { runs: FunnelRun[]; tz: string; keep: Record<string, string>; showAll: boolean }) {
  if (!all.length) return <Empty>No discovery run that asked a source in this period.</Empty>;
  const runs = showAll ? all : all.slice(0, RUNS_TABLE_LIMIT);
  return (
    <>
    <Table
      head={
        <tr>
          <th className={th}>Run</th>
          <th className={`${th} text-right`}>Raw</th>
          <th className={`${th} text-right`} title="Exact and semantic duplicates in the run">Duplicates</th>
          <th className={`${th} text-right`}>Seen before</th>
          <th className={`${th} text-right`}>Already covered</th>
          <th className={`${th} text-right`} title="No usable title, or no search demand">Unusable</th>
          <th className={`${th} text-right`}>New</th>
          <th className={`${th} text-right`} title="Irrelevant, failed validation, sent to an existing article">Turned down</th>
          <th className={`${th} text-right`}>Valid</th>
          <th className={`${th} text-right`}>Scheduled</th>
          <th className={`${th} text-right`}>Backlog</th>
          <th className={th}>Adds up</th>
        </tr>
      }
    >
      {runs.map((r) => {
        const f = r.funnel;
        const down = r.outcomes.irrelevant + r.outcomes.failed_validation + r.outcomes.routed;
        return (
          <tr key={`${r.at}-${r.runId}`}>
            <td className={td}>
              <Link className="underline" href={runHref(keep, r.runId, showAll)}>
                {when(r.at, tz)}
              </Link>
              <span className="block text-xs text-fg-subtle">
                {r.status}
                {r.trigger === "schedule" ? ", scheduled" : ", started by hand"}
              </span>
            </td>
            <td className={`${td} text-right tabular-nums`}>{f ? n(f.raw) : "—"}</td>
            <td className={`${td} text-right tabular-nums`}>{f ? n(f.exactDuplicates + f.semanticDuplicates) : "—"}</td>
            <td className={`${td} text-right tabular-nums`}>{f ? n(f.seenBefore) : n(r.totals.updated)}</td>
            <td className={`${td} text-right tabular-nums`}>{f ? n(f.alreadyCovered) : "—"}</td>
            <td className={`${td} text-right tabular-nums`}>{f ? n(f.unusable + f.noDemand) : "—"}</td>
            <td className={`${td} text-right tabular-nums`}>{f ? n(f.created) : n(r.totals.created)}</td>
            <td className={`${td} text-right tabular-nums`}>{n(down)}</td>
            <td className={`${td} text-right tabular-nums`}>{n(r.valid)}</td>
            <td className={`${td} text-right tabular-nums`}>{n(r.outcomes.scheduled)}</td>
            <td className={`${td} text-right tabular-nums`}>{n(r.outcomes.valid_backlog)}</td>
            <td className={td}>{!f ? <span className="text-xs text-fg-subtle">not recorded</span> : r.unaccounted ? <Pill tone="danger">Off by {n(Math.abs(r.unaccounted))}</Pill> : <Pill tone="success">Yes</Pill>}</td>
          </tr>
        );
      })}
    </Table>
    {runs.length < all.length && (
      <p className="mt-2 text-sm">
        <Link className="underline" href={`${runHref(keep, null, true)}#runs-h`}>
          Show all {n(all.length)} runs
        </Link>
      </p>
    )}
    </>
  );
}


type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const OWN = Object.values(DISCOVERY_KEYS) as string[];

/** True when the address asks for the funnel (a period or a run): the section then opens. */
export const discoveryRequested = (raw: Raw) => OWN.some((k) => first(raw[k]));

export type DiscoverySectionData = { period: DiscoveryPeriodChoice; scope: DiscoveryScope; dashboard: Awaited<ReturnType<typeof discoveryDashboard>> };

/**
 * The funnel for the page's one period (`dperiod`, `dfrom`, `dto`) and run (`drun`). The Discovery page passes the
 * period and scope it shares with Discovery activity, so "Latest 10" reads exactly the runs that section lists.
 */
export async function loadDiscoverySection(raw: Raw, opts: { now?: Date; timeZone?: string; period?: DiscoveryPeriodChoice; scope?: DiscoveryScope } = {}): Promise<DiscoverySectionData> {
  const now = opts.now ?? new Date();
  const run = first(raw[DISCOVERY_KEYS.run]);
  const period = opts.period ?? parseDiscoveryPeriod({ period: first(raw[DISCOVERY_KEYS.period]), from: first(raw[DISCOVERY_KEYS.from]), to: first(raw[DISCOVERY_KEYS.to]) }, now, opts.timeZone ?? "UTC");
  const scope = opts.scope ?? (await resolveDiscoveryScope(period, now));
  const runId = run && RUN_ID.test(run) ? run : null;
  return { period, scope, dashboard: await discoveryDashboard({ from: scope.from, to: scope.to, runIds: scope.runIds, runId, now }) };
}

/**
 * Editorial → Calendar → Discovery funnel (D-304, folded into the Calendar page by D-314; was /admin/calendar/discovery):
 * where every candidate of each topic discovery run went, from the raw topics the sources returned to the calendar, and
 * which stages of the discovery architecture run today. Discovery Activity above it gives the run-by-run reasons; both
 * follow the page's one period (DiscoveryPeriodFilter).
 */
export function DiscoverySection({ data, raw, timeZone: tz }: { data: DiscoverySectionData; raw: Raw; timeZone: string }) {
  const { period, scope, dashboard: d } = data;
  const keep = keepOf(raw, [DISCOVERY_KEYS.run, DISCOVERY_KEYS.all]);
  const latest = scope.latest !== null;
  const periodLabel = period.label;
  const runsWord = (k: number) => `${n(k)} ${k === 1 ? "run" : "runs"} that asked a source`;
  return (
    <section id="discovery" aria-labelledby="discovery-h" className="mb-6 scroll-mt-24">
      <h2 id="discovery-h" className="text-base font-semibold text-fg">
        Discovery funnel{" "}
        <span className="text-sm font-normal text-fg-muted">
          ({periodLabel}: {runsWord(d.runs.length)}, {n(d.total.created)} new {d.total.created === 1 ? "topic" : "topics"}, {n(d.backlogNow)} valid waiting)
        </span>
      </h2>
      <p className="mt-1 text-sm text-fg-muted">
        Where every topic each discovery run found went: duplicates, topics seen before or already covered, new topics, and what validation and scheduling did with them.
        {latest ? ` It covers the same ${n(scope.latest ?? 0)} newest runs as Discovery activity; a run where no source was due has no funnel.` : " A run where no source was due has no funnel."}
      </p>
      <div className="mb-6 mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-fg-subtle">
          Settings: <Link className="underline" href={calendarSettingsHref("topic-discovery")}>Discovery</Link> · <Link className="underline" href={calendarSettingsHref("topic-validation")}>Validation</Link> ·{" "}
          <Link className="underline" href={calendarSettingsHref("topic-ranking")}>Ranking</Link>
        </span>
      </div>
      {d.truncated && <p className="mb-3 text-sm text-fg-subtle">Only the newest 200 runs of this period that asked a source are counted.</p>}

          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Raw topics discovered" value={n(d.total.raw)} hint={`${runsWord(d.runs.length)}${d.legacyRuns ? ` (${n(d.legacyRuns)} from before the funnel was recorded)` : ""}`} />
            <Stat label="New topics" value={n(d.total.created)} hint={d.total.raw ? `${pct(d.total.created, d.total.raw)} of raw` : undefined} />
            <Stat label="Valid topics" value={n(d.valid)} hint={`${n(d.outcomes.scheduled)} scheduled`} />
            <Stat label="Remaining valid backlog" value={n(d.backlogNow)} hint="Valid topics waiting for a calendar slot now, from any run" />
          </div>

          <div className="mb-6 grid gap-4 lg:grid-cols-2">
            <Card>
              <h3 className="mb-1 text-base font-semibold text-fg">Before validation</h3>
              <p className="mb-4 text-sm text-fg-muted">{periodLabel}: each raw candidate ends in one step.</p>
              <FunnelBars f={d.total} label={latest ? "These runs" : "This period"} />
            </Card>
            <Card>
              <h3 className="mb-1 text-base font-semibold text-fg">After validation</h3>
              <p className="mb-4 text-sm text-fg-muted">Where these runs&apos; new topics are now.</p>
              <Outcomes outcomes={d.outcomes} created={d.total.created} valid={d.valid} />
            </Card>
          </div>

          <Card className="mb-6">
            <h3 className="mb-1 text-base font-semibold text-fg">Why topics were turned down</h3>
            <p className="mb-2 text-sm text-fg-muted">
              {periodLabel}, from the validator&apos;s decisions, most frequent first. Open a reason for examples and their evidence. Topics dropped before validation as already covered are under{" "}
              <Link className="underline" href="/admin/calendar?status=closed&validation=invalid">Calendar → Closed, validation Invalid</Link>.
            </p>
            <Reasons reasons={d.reasons} />
          </Card>

          {d.selected && (
            <Card className="mb-6">
              <div id="run" className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold text-fg">Run of {when(d.selected.at, tz)}</h3>
                <span className="text-sm text-fg-muted">
                  {d.selected.status}
                  {d.selected.runId && (
                    <>
                      {" · "}
                      <Link className="underline" href={`/admin/crewai/runs/${d.selected.runId}`}>run log</Link>
                    </>
                  )}
                  {" · "}
                  <Link className="underline" href={runHref(keep, null)}>close</Link>
                </span>
              </div>
              {d.selected.error && <p className="mb-3 text-sm text-danger [overflow-wrap:anywhere]">{d.selected.error}</p>}
              {Object.keys(d.selected.sources).length > 0 && (
                <p className="mb-4 text-sm text-fg-muted">
                  Sources asked: {Object.entries(d.selected.sources).map(([k, v]) => `${SOURCE_NAMES[k] ?? k} ${v.status}${v.found ? ` (${n(v.found)})` : ""}`).join(" · ")}
                </p>
              )}
              <div className="grid gap-6 lg:grid-cols-2">
                <div>
                  <h4 className="mb-3 text-sm font-semibold text-fg">Before validation</h4>
                  {d.selected.funnel ? <FunnelBars f={d.selected.funnel} label="This run" /> : <Empty>This run is from before the funnel was recorded: {n(d.selected.totals.topics)} topics, {n(d.selected.totals.created)} new, {n(d.selected.totals.updated)} seen before.</Empty>}
                  {d.selected.funnel && d.selected.funnel.drops.length > 0 && (
                    <details className="mt-4 text-sm">
                      <summary className="cursor-pointer text-fg-muted">Already covered ({n(d.selected.funnel.alreadyCovered)}): examples</summary>
                      <ul className="mt-2 space-y-1 text-fg-muted">
                        {d.selected.funnel.drops.map((x, i) => (
                          <li key={i} className="[overflow-wrap:anywhere]">
                            <span className="text-fg">{x.title}</span>: {x.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
                <div>
                  <h4 className="mb-3 text-sm font-semibold text-fg">After validation</h4>
                  <Outcomes outcomes={d.selected.outcomes} created={d.selected.funnel?.created ?? d.selected.totals.created ?? 0} valid={d.selected.valid} />
                  <h4 className="mb-2 mt-5 text-sm font-semibold text-fg">Why topics were turned down</h4>
                  <Reasons reasons={d.selected.reasons} />
                </div>
              </div>
            </Card>
          )}

          <section className="mb-6" aria-labelledby="runs-h">
            <h3 id="runs-h" className="mb-3 text-base font-semibold text-fg">
              Runs <span className="text-sm font-normal text-fg-muted">({periodLabel}; open one for its funnel and reasons)</span>
            </h3>
            <RunsTable runs={d.runs} tz={tz} keep={keep} showAll={latest || first(raw[DISCOVERY_KEYS.all]) === "1"} />
          </section>

          <Card>
            <h3 className="mb-1 text-base font-semibold text-fg">Discovery stages</h3>
            <p className="mb-4 text-sm text-fg-muted">Each stage of discovery and what does it today, with each source&apos;s last outcome.</p>
            <ul className="divide-y divide-line">
              {ARCHITECTURE.map((a) => (
                <li key={a.stage} className="grid gap-1 py-3 text-sm sm:grid-cols-[14rem_7rem_minmax(0,1fr)] sm:gap-3">
                  <span className="font-medium text-fg">{a.stage}</span>
                  <span>
                    <Pill tone={STATE_TONE[a.state]}>{STATE_WORDS[a.state]}</Pill>
                  </span>
                  <span className="text-fg-muted">
                    {a.does}
                    {a.sources.map((s) => {
                      const st = d.sourceStates[s];
                      return (
                        <span key={s} className="mt-0.5 block text-xs text-fg-subtle">
                          {SOURCE_NAMES[s] ?? s}: {st ? `last asked ${when(st.lastAttemptAt, tz)}, ${st.lastStatus ?? "no outcome"}${st.lastFound ? `, ${n(st.lastFound)} found` : ""}` : "never asked"}
                        </span>
                      );
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
    </section>
  );
}
