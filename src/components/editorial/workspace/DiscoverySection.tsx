import Link from "@/components/admin/AdminLink";
import { Card, PILL_TONES, Stat } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { discoveryDashboard, type FunnelRun } from "@/lib/editorial/discovery-funnel";
import { resolveDiscoveryScope, type DiscoveryScope } from "@/lib/editorial/discovery-activity";
import { parseDiscoveryPeriod, type DiscoveryPeriodChoice } from "@/lib/editorial/discovery-activity-policy";
import { ARCHITECTURE, FUNNEL_STEPS, OUTCOME_BUCKETS, reconcile, type DiscoveryFunnel, type OutcomeBucket, type ReasonGroup } from "@/lib/editorial/discovery-funnel-policy";
import { calendarSectionHref, DISCOVERY_KEYS, keepOf } from "@/lib/editorial/calendar-address-keys";
import { decisionCounts, listDecisions } from "@/lib/editorial/discovery-decisions";
import { decisionReason, DISCOVERY_DECISION_LABELS, DISCOVERY_DECISIONS, type DiscoveryDecision } from "@/lib/editorial/discovery-decisions-policy";
import { ledgerSentence, zeroResultLines } from "@/lib/editorial/discovery-ledger";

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

/** An empty section as one quiet line, not a large dashed box (D-330: "improve readability"). */
function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-fg-subtle">{children}</p>;
}

/** Raw → each step → new topics, as bars against the raw count. */
function FunnelBars({ f, label }: { f: DiscoveryFunnel; label: string }) {
  if (!f.raw) return <Quiet>No candidates in {label.toLowerCase()}.</Quiet>;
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
  if (!total) return <Quiet>No new topics to follow yet.</Quiet>;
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
  if (!reasons.length) return <Quiet>No topic was turned down by validation.</Quiet>;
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

type Selected = NonNullable<DiscoverySectionData["dashboard"]["selected"]>;

type Decisions = NonNullable<DiscoverySectionData["decisions"]>;

/** A link to a page of the selected run's decisions (one decision, or all), keeping the rest of the address. */
function decisionsHref(keep: Record<string, string>, runId: string, decision: DiscoveryDecision | null, page: number) {
  return `${calendarSectionHref("run", keep, { [DISCOVERY_KEYS.run]: runId, [DISCOVERY_KEYS.decision]: decision, [DISCOVERY_KEYS.page]: page > 1 ? String(page) : null })}`;
}

/**
 * KAN-169: what became of every raw candidate of the run, one decision each with its reason, grouped by decision and
 * read a page at a time from the server (seo_discovery_decisions keeps them 30 days). Titles are shown as text.
 */
function CandidateDecisions({ runId, data, keep, open }: { runId: string; data: Decisions; keep: Record<string, string>; open: boolean }) {
  const { counts, list, decision } = data;
  if (!counts.total) return <Quiet>No candidate decisions are recorded for this run (runs before KAN-169, or older than 30 days).</Quiet>;
  const kinds = DISCOVERY_DECISIONS.filter((k) => counts.byDecision[k]);
  return (
    <details className="text-sm" open={open}>
      <summary className="cursor-pointer text-fg-muted">
        Every candidate ({n(counts.total)}): {kinds.map((k) => `${DISCOVERY_DECISION_LABELS[k].toLowerCase()} ${n(counts.byDecision[k])}`).join(", ")}
      </summary>
      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1" aria-label="Show one decision">
        <Link className={decision ? "underline" : "font-medium text-fg"} href={decisionsHref(keep, runId, null, 1)} scroll={false} aria-current={decision ? undefined : "true"}>
          All
        </Link>
        {kinds.map((k) => (
          <Link key={k} className={decision === k ? "font-medium text-fg" : "underline"} href={decisionsHref(keep, runId, k, 1)} scroll={false} aria-current={decision === k ? "true" : undefined}>
            {DISCOVERY_DECISION_LABELS[k]} ({n(counts.byDecision[k])})
          </Link>
        ))}
      </p>
      <ul className="mt-2 space-y-1">
        {list.rows.map((r, i) => {
          const head = i === 0 || list.rows[i - 1]!.decision !== r.decision;
          return (
            <li key={r.candidateKey}>
              {head && <p className="mt-3 font-medium text-fg">{DISCOVERY_DECISION_LABELS[r.decision]}</p>}
              <p className="text-fg-muted [overflow-wrap:anywhere]">
                <span className="text-fg">{r.title || r.candidateKey}</span>
                {r.source && <span className="text-xs text-fg-subtle"> ({SOURCE_NAMES[r.source] ?? r.source})</span>}: {decisionReason(r)}
              </p>
            </li>
          );
        })}
      </ul>
      {list.pages > 1 && (
        <p className="mt-3 flex flex-wrap items-center gap-3">
          {list.page > 1 && (
            <Link className="underline" href={decisionsHref(keep, runId, decision, list.page - 1)} scroll={false}>
              Previous
            </Link>
          )}
          <span className="text-fg-subtle">
            Page {n(list.page)} of {n(list.pages)}
          </span>
          {list.page < list.pages && (
            <Link className="underline" href={decisionsHref(keep, runId, decision, list.page + 1)} scroll={false}>
              Next
            </Link>
          )}
        </p>
      )}
    </details>
  );
}

/** One run's details, drawn inside its row of the Runs list when it is open (D-330: "keep expandable, not open on top"). */
function RunDetails({ run, keep, decisions }: { run: Selected; keep: Record<string, string>; decisions: DiscoverySectionData["decisions"] }) {
  const created = run.funnel?.created ?? run.totals.created ?? 0;
  const outcomesTotal = Object.values(run.outcomes).reduce((a, b) => a + b, 0);
  const nothing = (!run.funnel || !run.funnel.raw) && !outcomesTotal && !run.reasons.length;
  return (
    <div id="run" className="mt-3 scroll-mt-24 space-y-4 border-t border-line pt-3">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
        {run.runId && (
          <Link className="underline" href={`/admin/crewai/runs/${run.runId}`}>
            Run log
          </Link>
        )}
        <Link className="underline" href={runHref(keep, null)} scroll={false}>
          Hide details
        </Link>
      </p>
      {run.error && <p className="text-sm text-danger [overflow-wrap:anywhere]">{run.error}</p>}
      {run.ledger && ledgerSentence(run.ledger) && <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">{ledgerSentence(run.ledger)}</p>}
      {zeroResultLines(run.ledger, SOURCE_NAMES).length > 0 && (
        <div className="text-sm">
          <p className="font-medium text-fg">Why no new topic</p>
          <ul className="mt-1 space-y-0.5 text-fg-muted">
            {zeroResultLines(run.ledger, SOURCE_NAMES).map((line) => (
              <li key={line} className="[overflow-wrap:anywhere]">
                {line}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run.runId && decisions && <CandidateDecisions runId={run.runId} data={decisions} keep={keep} open={Boolean(decisions.decision || decisions.list.page > 1)} />}
      {Object.keys(run.sources).length > 0 && (
        <p className="text-sm text-fg-muted">
          <span className="font-medium text-fg">Sources asked:</span> {Object.entries(run.sources).map(([k, v]) => `${SOURCE_NAMES[k] ?? k} ${v.status}${v.found ? ` (${n(v.found)})` : ""}`).join(" · ")}
        </p>
      )}
      {nothing ? (
        <Quiet>{run.funnel ? "Nothing came of this run: no candidates, no new topics and nothing turned down." : `This run is from before the funnel was recorded: ${n(run.totals.topics)} topics, ${n(run.totals.created)} new, ${n(run.totals.updated)} seen before.`}</Quiet>
      ) : (
        <div className="space-y-5">
          <div>
            <h4 className="mb-2 text-sm font-semibold text-fg">Before validation</h4>
            {run.funnel ? <FunnelBars f={run.funnel} label="This run" /> : <Quiet>This run is from before the funnel was recorded: {n(run.totals.topics)} topics, {n(run.totals.created)} new, {n(run.totals.updated)} seen before.</Quiet>}
            {run.funnel && run.funnel.drops.length > 0 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer text-fg-muted">Already covered ({n(run.funnel.alreadyCovered)}): examples</summary>
                <ul className="mt-2 space-y-1 text-fg-muted">
                  {run.funnel.drops.map((x, i) => (
                    <li key={i} className="[overflow-wrap:anywhere]">
                      <span className="text-fg">{x.title}</span>: {x.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <div>
            <h4 className="mb-2 text-sm font-semibold text-fg">After validation</h4>
            <Outcomes outcomes={run.outcomes} created={created} valid={run.valid} />
          </div>
          {run.reasons.length > 0 && (
            <div>
              <h4 className="mb-1 text-sm font-semibold text-fg">Why topics were turned down</h4>
              <Reasons reasons={run.reasons} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** A run's count, as a small label and value that wraps with the others (no wide table, no sideways scrolling). */
function Figure({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap" title={title}>
      <span className="text-xs text-fg-subtle">{label}</span>
      <span className="text-sm font-semibold tabular-nums text-fg">{value}</span>
    </span>
  );
}

/**
 * The Runs list (D-330): one row per run, newest first, its counts on a line that wraps, and the run's details opening
 * inside its own row (Details), not in a panel above the list.
 */
function RunsTable({ runs: all, tz, keep, showAll, selected, decisions }: { runs: FunnelRun[]; tz: string; keep: Record<string, string>; showAll: boolean; selected: Selected | null; decisions: DiscoverySectionData["decisions"] }) {
  if (!all.length) return <Quiet>No discovery run that asked a source in this period.</Quiet>;
  const runs = showAll ? all : all.slice(0, RUNS_TABLE_LIMIT);
  const isOpen = (r: FunnelRun) => !!selected && !!r.runId && selected.runId === r.runId;
  const extra = selected && !runs.some(isOpen) ? selected : null;
  return (
    <>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {runs.map((r) => {
          const f = r.funnel;
          const down = r.outcomes.irrelevant + r.outcomes.failed_validation + r.outcomes.routed;
          const open = isOpen(r);
          return (
            <li key={`${r.at}-${r.runId}`} className={`px-4 py-3 ${open ? "bg-surface-muted/60" : ""}`}>
              <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
                <div className="min-w-[9rem]">
                  <Link className="font-medium text-fg underline" href={runHref(keep, r.runId, showAll)} scroll={false}>
                    {when(r.at, tz)}
                  </Link>
                  <span className="block text-xs text-fg-subtle">
                    {r.status}
                    {r.trigger === "schedule" ? ", scheduled" : ", started by hand"}
                  </span>
                </div>
                {/* On a phone (D-335) a run's card shows what it found, how many were new and how many were valid; the
                    other counts fold under "More counts". */}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:hidden">
                  <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <Figure label="Found" value={f ? n(f.raw) : "—"} />
                    <Figure label="New" value={f ? n(f.created) : n(r.totals.created)} />
                    <Figure label="Valid" value={n(r.valid)} />
                    <span>{!f ? <span className="text-xs text-fg-subtle">Funnel not recorded</span> : r.unaccounted ? <Pill tone="danger">Off by {n(Math.abs(r.unaccounted))}</Pill> : <Pill tone="success">Adds up</Pill>}</span>
                  </div>
                  <details className="group">
                    <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1 text-sm font-medium text-accent-text">
                      More counts <span aria-hidden="true" className="transition-transform group-open:rotate-180">⌄</span>
                    </summary>
                    <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <Figure label="Duplicates" value={f ? n(f.exactDuplicates + f.semanticDuplicates) : "—"} />
                      <Figure label="Seen before" value={f ? n(f.seenBefore) : n(r.totals.updated)} />
                      <Figure label="Already covered" value={f ? n(f.alreadyCovered) : "—"} />
                      <Figure label="Unusable" value={f ? n(f.unusable + f.noDemand) : "—"} />
                      <Figure label="Turned down" value={n(down)} />
                      <Figure label="Scheduled" value={n(r.outcomes.scheduled)} />
                      <Figure label="Backlog" value={n(r.outcomes.valid_backlog)} />
                    </div>
                  </details>
                </div>
                <div className="hidden min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-1 sm:flex">
                  <Figure label="Raw" value={f ? n(f.raw) : "—"} />
                  <Figure label="Duplicates" value={f ? n(f.exactDuplicates + f.semanticDuplicates) : "—"} title="Exact and semantic duplicates in the run" />
                  <Figure label="Seen before" value={f ? n(f.seenBefore) : n(r.totals.updated)} />
                  <Figure label="Already covered" value={f ? n(f.alreadyCovered) : "—"} />
                  <Figure label="Unusable" value={f ? n(f.unusable + f.noDemand) : "—"} title="No usable title, or no search demand" />
                  <Figure label="New" value={f ? n(f.created) : n(r.totals.created)} />
                  <Figure label="Turned down" value={n(down)} title="Irrelevant, failed validation, sent to an existing article" />
                  <Figure label="Valid" value={n(r.valid)} />
                  <Figure label="Scheduled" value={n(r.outcomes.scheduled)} />
                  <Figure label="Backlog" value={n(r.outcomes.valid_backlog)} />
                  <span>{!f ? <span className="text-xs text-fg-subtle">Funnel not recorded</span> : r.unaccounted ? <Pill tone="danger">Off by {n(Math.abs(r.unaccounted))}</Pill> : <Pill tone="success">Adds up</Pill>}</span>
                </div>
                {r.runId &&
                  (open ? (
                    <Link className={`${buttonClass("ghost", "sm")} shrink-0`} href={runHref(keep, null)} scroll={false}>
                      Close
                    </Link>
                  ) : (
                    <Link className={`${buttonClass("ghost", "sm")} shrink-0`} href={runHref(keep, r.runId, showAll)} scroll={false} aria-label={`Details of the run of ${when(r.at, tz)}`}>
                      Details
                    </Link>
                  ))}
              </div>
              {open && <RunDetails run={selected!} keep={keep} decisions={decisions} />}
            </li>
          );
        })}
        {extra && (
          <li className="bg-surface-muted/60 px-4 py-3">
            <p className="font-medium text-fg">Run of {when(extra.at, tz)}</p>
            <span className="block text-xs text-fg-subtle">{extra.status}</span>
            <RunDetails run={extra} keep={keep} decisions={decisions} />
          </li>
        )}
      </ul>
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

export type DiscoverySectionData = {
  period: DiscoveryPeriodChoice;
  scope: DiscoveryScope;
  dashboard: Awaited<ReturnType<typeof discoveryDashboard>>;
  /** KAN-169: the selected run's candidate decisions (counts, and the page asked for), or null without a run. */
  decisions: { counts: Awaited<ReturnType<typeof decisionCounts>>; list: Awaited<ReturnType<typeof listDecisions>>; decision: DiscoveryDecision | null } | null;
};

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
  const asked = first(raw[DISCOVERY_KEYS.decision]);
  const decision = (DISCOVERY_DECISIONS as readonly string[]).includes(asked ?? "") ? (asked as DiscoveryDecision) : null;
  const page = Math.max(1, Math.min(10_000, Number.parseInt(first(raw[DISCOVERY_KEYS.page]) ?? "1", 10) || 1));
  const [dashboard, decisions] = await Promise.all([
    discoveryDashboard({ from: scope.from, to: scope.to, runIds: scope.runIds, runId, now }),
    runId ? Promise.all([decisionCounts(runId), listDecisions(runId, { decision, page })]).then(([counts, list]) => ({ counts, list, decision })) : Promise.resolve(null),
  ]);
  return { period, scope, dashboard, decisions };
}

/**
 * Editorial → Calendar → Discovery funnel (D-304, folded into the Calendar page by D-314; was /admin/calendar/discovery):
 * where every candidate of each topic discovery run went, from the raw topics the sources returned to the calendar, and
 * which stages of the discovery architecture run today. Discovery Activity above it gives the run-by-run reasons; both
 * follow the page's one period (DiscoveryPeriodFilter).
 */
export function DiscoverySection({ data, raw, timeZone: tz }: { data: DiscoverySectionData; raw: Raw; timeZone: string }) {
  const { period, scope, dashboard: d } = data;
  const keep = keepOf(raw, [DISCOVERY_KEYS.run, DISCOVERY_KEYS.all, DISCOVERY_KEYS.decision, DISCOVERY_KEYS.page]);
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
            {d.reasons.length === 0 ? (
              <Quiet>{periodLabel}: no topic was turned down by validation.</Quiet>
            ) : (
            <>
            <p className="mb-2 text-sm text-fg-muted">
              {periodLabel}, from the validator&apos;s decisions, most frequent first. Open a reason for examples and their evidence. Topics dropped before validation as already covered are under{" "}
              <Link className="underline" href="/admin/calendar?status=closed&validation=invalid">Calendar → Closed, validation Invalid</Link>.
            </p>
            <Reasons reasons={d.reasons} />
            </>
            )}
          </Card>

          <section className="mb-6" aria-labelledby="runs-h">
            <h3 id="runs-h" className="mb-3 text-base font-semibold text-fg">
              Runs <span className="text-sm font-normal text-fg-muted">({periodLabel}; press Details on a run for its funnel and reasons)</span>
            </h3>
            <RunsTable runs={d.runs} tz={tz} keep={keep} showAll={latest || first(raw[DISCOVERY_KEYS.all]) === "1"} selected={d.selected} decisions={data.decisions} />
          </section>

          <details className="rounded-xl border border-line bg-surface p-5 shadow-sm sm:p-6">
            <summary className="cursor-pointer text-base font-semibold text-fg">Discovery stages</summary>
            <p className="mb-4 mt-1 text-sm text-fg-muted">Each stage of discovery and what does it today, with each source&apos;s last outcome.</p>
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
          </details>
    </section>
  );
}
