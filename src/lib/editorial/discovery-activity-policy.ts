import type { DiscoveryFunnel, OutcomeBucket } from "./discovery-funnel-policy";

/**
 * Discovery Activity (Phase 5 of the admin redesign, D-309): what topic discovery did in a period, run by run, with
 * the reason every run added topics or nothing. Pure rules, no database: discovery-activity.ts reads the records.
 * Every number is a count of recorded runs and topics; nothing is estimated.
 */

export const ACTIVITY_PERIODS = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", custom: "Custom range" } as const;
export type ActivityPeriodKey = keyof typeof ACTIVITY_PERIODS;
export type ActivityPeriod = { key: ActivityPeriodKey; from: Date; to: Date; label: string; fromDay: string | null; toDay: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOURS: Record<Exclude<ActivityPeriodKey, "custom">, number> = { "24h": 24, "7d": 168, "30d": 720 };
/** The longest custom range, so a page never reads a year of hourly runs. */
export const MAX_CUSTOM_DAYS = 92;

/**
 * The period from the page's query (`period`, and `from` / `to` as YYYY-MM-DD for a custom range, both days included,
 * in UTC). Anything missing or malformed falls back to the last 7 days; a custom range longer than 92 days is cut to its
 * last 92 days, and from after to is swapped. Pure.
 */
export function parseActivityPeriod(q: { period?: string | null; from?: string | null; to?: string | null }, now: Date): ActivityPeriod {
  const key = (q.period && q.period in ACTIVITY_PERIODS ? q.period : "7d") as ActivityPeriodKey;
  if (key === "custom" && q.from && DAY.test(q.from) && !Number.isNaN(Date.parse(`${q.from}T00:00:00Z`))) {
    const toDay = q.to && DAY.test(q.to) && !Number.isNaN(Date.parse(`${q.to}T00:00:00Z`)) ? q.to : now.toISOString().slice(0, 10);
    const [first, last] = q.from <= toDay ? [q.from, toDay] : [toDay, q.from];
    const end = new Date(new Date(`${last}T00:00:00Z`).getTime() + 86_400_000);
    const tooLong = end.getTime() - Date.parse(`${first}T00:00:00Z`) > MAX_CUSTOM_DAYS * 86_400_000;
    const from = tooLong ? new Date(end.getTime() - MAX_CUSTOM_DAYS * 86_400_000) : new Date(`${first}T00:00:00Z`);
    const fromDay = from.toISOString().slice(0, 10);
    const to = end > now && from <= now ? now : end;
    return { key, from, to, label: fromDay === last ? `${last} (UTC)` : `${fromDay} to ${last} (UTC)`, fromDay, toDay: last };
  }
  const k = key === "custom" ? "7d" : key;
  return { key: k, from: new Date(now.getTime() - HOURS[k] * 3_600_000), to: now, label: ACTIVITY_PERIODS[k], fromDay: null, toDay: null };
}

export type SourceOutcome = { status: string; found: number; error?: string | null; note?: string | null };

/** One discovery execution: a find_content_topics_flow run, with its sync record when it asked a source. */
export type Execution = {
  runId: string | null;
  at: string;
  finishedAt: string | null;
  /** queued, running, succeeded, failed, cancelled (the flow run), or the sync record's status for a run with no flow row. */
  runStatus: string;
  /** The flow's outcome: topics_found, nothing_new, nothing_found, nothing_due, disabled; null when not recorded. */
  outcome: string | null;
  /** The sync record's status (succeeded, partial, failed, skipped), null when the run asked no source. */
  syncStatus: string | null;
  trigger: string;
  actor: string | null;
  error: string | null;
  sources: Record<string, SourceOutcome>;
  /** Per source, why it was not asked (from the run's notes: not due until …, switched off, no interval). */
  notes: Record<string, string>;
  funnel: DiscoveryFunnel | null;
  /** Where the run's new topics are now. */
  outcomes: Record<OutcomeBucket, number>;
  /** Valid topics waiting for validation (or a date) that this run handed to the next flow, when it recorded them. */
  pendingValidation: number;
  validWaiting: number;
};

export type ExecutionKind = "succeeded" | "failed" | "skipped" | "running" | "cancelled";

/** How a run counts: failed, skipped (nothing due or discovery off), running, cancelled, or succeeded (partly or not). Pure. */
export function kindOf(e: Pick<Execution, "runStatus" | "outcome" | "syncStatus">): ExecutionKind {
  if (e.runStatus === "failed" || e.syncStatus === "failed") return "failed";
  if (e.runStatus === "queued" || e.runStatus === "running" || e.runStatus === "retrying" || e.runStatus === "paused_budget") return "running";
  if (e.runStatus === "cancelled") return "cancelled";
  if (e.outcome === "nothing_due" || e.outcome === "disabled" || e.syncStatus === "skipped") return "skipped";
  return "succeeded";
}

const SOURCE_NAMES: Record<string, string> = { x: "X", dataforseo: "DataForSEO", news: "Content sources", gsc: "Search Console gaps", gaps: "Search Console gaps", ideas: "Content ideas" };
export const sourceName = (k: string) => SOURCE_NAMES[k] ?? k;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Per run: received (raw), accepted (new topics), merged (duplicates and seen before), rejected (dropped or turned down), scheduled. Pure. */
export function runCounts(e: Pick<Execution, "funnel" | "outcomes">) {
  const f = e.funnel;
  const o = e.outcomes;
  const turnedDown = o.irrelevant + o.failed_validation + o.routed + o.rejected;
  return {
    received: f ? f.raw : null,
    accepted: f ? f.created : null,
    merged: f ? f.exactDuplicates + f.semanticDuplicates + f.seenBefore : null,
    rejected: f ? f.unusable + f.noDemand + f.alreadyCovered + turnedDown : turnedDown,
    scheduled: o.scheduled,
  };
}

/**
 * Why the run added topics or nothing, in one or two sentences from its own record: discovery off, no source due
 * (each source's own reason), every source failing or empty, every candidate dropped (by step), or what became of its
 * new topics. Pure.
 */
export function explainRun(e: Execution): string {
  const kind = kindOf(e);
  const notes = Object.entries(e.notes);
  const sources = Object.entries(e.sources);
  if (kind === "running") return "Still running.";
  if (kind === "cancelled") return "Cancelled before it finished.";
  if (e.outcome === "disabled") return "Nothing ran: topic discovery is switched off (Editorial settings → Topic discovery).";
  if (kind === "failed") {
    const failed = sources.filter(([, s]) => s.status === "failed");
    const why = e.error ?? failed.map(([k, s]) => `${sourceName(k)}: ${s.error ?? "failed"}`).join("; ");
    return `Failed${why ? `: ${why}` : "."}${failed.length && failed.length < sources.filter(([, s]) => s.status !== "skipped").length ? " The other sources carried on." : ""}`;
  }
  if (kind === "skipped") {
    const why = notes.map(([k, v]) => `${sourceName(k)}: ${v}`).join(" ");
    return `No source was due, so none was asked.${why ? ` ${why}` : ""}`;
  }
  const f = e.funnel;
  const asked = sources.filter(([, s]) => s.status !== "skipped");
  const raw = f ? f.raw : sources.reduce((n, [, s]) => n + (s.found || 0), 0);
  if (!raw) {
    if (!asked.length) return "No source was asked.";
    const each = asked.map(([k, s]) => `${sourceName(k)} ${s.status === "failed" ? `failed (${s.error ?? "no detail"})` : `returned nothing${s.note ? ` (${s.note})` : ""}`}`);
    return `The sources asked returned no candidates: ${each.join("; ")}.`;
  }
  if (!f) return `${plural(raw, "candidate")} found; this run is from before the funnel was recorded.`;
  if (!f.created) {
    const steps = (
      [
        ["exact duplicates", f.exactDuplicates],
        ["semantic duplicates", f.semanticDuplicates],
        ["seen before", f.seenBefore],
        ["already covered", f.alreadyCovered],
        ["no usable title", f.unusable],
        ["no search demand", f.noDemand],
      ] as [string, number][]
    )
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([label, n]) => `${n} ${label}`);
    return `No new topic: all ${plural(raw, "candidate")} were dropped (${steps.join(", ") || "no step recorded"}).`;
  }
  const o = e.outcomes;
  const parts = [`Added ${plural(f.created, "new topic")} of ${plural(raw, "candidate")}.`];
  const now: string[] = [];
  if (o.scheduled) now.push(`${o.scheduled} on the calendar`);
  if (o.valid_backlog) now.push(`${o.valid_backlog} valid and waiting for a date`);
  if (o.waiting + o.validation_error + o.needs_review) now.push(`${o.waiting + o.validation_error + o.needs_review} not validated yet`);
  const down = o.irrelevant + o.failed_validation + o.routed + o.rejected;
  if (down) now.push(`${down} turned down`);
  if (o.expired) now.push(`${o.expired} expired`);
  if (o.removed) now.push(`${o.removed} deleted`);
  if (now.length) parts.push(`Now: ${now.join(", ")}.`);
  return parts.join(" ");
}

/** The period's totals over its executions, plus the scheduling runs' own count of topics they gave dates. Pure. */
export function summarize(executions: Execution[], scheduledInPeriod: number, backlogNow: number) {
  const k = { succeeded: 0, failed: 0, skipped: 0, running: 0, cancelled: 0, partial: 0 };
  const t = { raw: 0, exactDuplicates: 0, semanticDuplicates: 0, seenBefore: 0, alreadyCovered: 0, created: 0, irrelevant: 0, invalid: 0, valid: 0, onCalendar: 0 };
  for (const e of executions) {
    const kind = kindOf(e);
    k[kind]++;
    if (kind === "succeeded" && e.syncStatus === "partial") k.partial++;
    if (e.funnel) {
      t.raw += e.funnel.raw;
      t.exactDuplicates += e.funnel.exactDuplicates;
      t.semanticDuplicates += e.funnel.semanticDuplicates;
      t.seenBefore += e.funnel.seenBefore;
      t.alreadyCovered += e.funnel.alreadyCovered;
      t.created += e.funnel.created;
    }
    t.irrelevant += e.outcomes.irrelevant;
    t.invalid += e.outcomes.failed_validation + e.outcomes.routed;
    t.valid += e.outcomes.scheduled + e.outcomes.valid_backlog + e.outcomes.expired;
    t.onCalendar += e.outcomes.scheduled;
  }
  return { executions: executions.length, ...k, ...t, scheduledInPeriod, backlogNow };
}

export type SourceDueState = { source: string; due: boolean; nextDueAt: string | null; reason: string | null };

/**
 * When discovery will next ask a source: now (a source is due, the next hourly run asks it) or the earliest time a
 * source becomes due; null when discovery is off or no source has an interval. Pure.
 */
export function nextEligible(enabled: boolean, states: SourceDueState[]): { at: string | null; dueNow: boolean; sources: string[] } {
  if (!enabled) return { at: null, dueNow: false, sources: [] };
  const dueNow = states.filter((s) => s.due);
  if (dueNow.length) return { at: null, dueNow: true, sources: dueNow.map((s) => s.source) };
  const timed = states.filter((s) => s.nextDueAt).sort((a, b) => Date.parse(a.nextDueAt!) - Date.parse(b.nextDueAt!));
  if (!timed.length) return { at: null, dueNow: false, sources: [] };
  const at = timed[0]!.nextDueAt!;
  return { at, dueNow: false, sources: timed.filter((s) => s.nextDueAt === at).map((s) => s.source) };
}
