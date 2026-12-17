import type { MentionType } from "./classify";

/**
 * KAN-223 (D-428): visibility recomputed from dated observations with every number shown (pure, no I/O).
 *
 * - Only accepted observations count (API answers, and manual entries an editor reviewed); pending and rejected manual
 *   entries are reported apart.
 * - The denominator is the observations where the assistant answered: linked citations + unlinked mentions + absent.
 *   Unavailable observations (outage, timeout, refusal) are NOT in it and are reported on their own: an outage is never
 *   zero visibility. With no answered observation a rate is null ("no data"), never 0.
 * - Coverage: what the paid runs in the range planned against what they collected, so a run cut short by its budget or
 *   an outage shows as missing samples rather than as absence.
 */
export type ObservationRow = { observedOn: string; provider: string; mentionType: MentionType; method: "api" | "manual"; reviewState: "accepted" | "pending_review" | "rejected"; queryVersion: number | null; itemId?: string | null; noAnswer?: boolean };
export type RunRow = { runOn: string; planned: number; collected: number; unavailable: number; status: string };

export type Rate = { numerator: number; denominator: number; value: number | null };
export type Counts = { samples: number; linked: number; unlinked: number; absent: number; unavailable: number; answered: number; noAnswer: number; api: number; manual: number };
export type VisibilityGroup = Counts & { key: string; citationRate: Rate; mentionRate: Rate; presenceRate: Rate; firstObserved: string | null; lastObserved: string | null; status: "ok" | "no_data" | "unavailable_only" };
export type VisibilityReport = {
  from: string;
  to: string;
  queryVersions: number[];
  overall: VisibilityGroup;
  byProvider: VisibilityGroup[];
  coverage: { runs: number; planned: number; collected: number; unavailable: number; missing: number; share: Rate };
  excluded: { pendingReview: number; rejected: number; outsideRange: number };
  method: string;
};

export const VISIBILITY_METHOD = "ai-geo-visibility-v1: rates over answered observations only; unavailable excluded and shown apart; null when nothing was answered";

const rate = (numerator: number, denominator: number): Rate => ({ numerator, denominator, value: denominator > 0 ? numerator / denominator : null });

export function groupOf(key: string, rows: ObservationRow[]): VisibilityGroup {
  const c: Counts = { samples: rows.length, linked: 0, unlinked: 0, absent: 0, unavailable: 0, answered: 0, noAnswer: 0, api: 0, manual: 0 };
  for (const r of rows) {
    if (r.mentionType === "linked_citation") c.linked++;
    else if (r.mentionType === "unlinked_mention") c.unlinked++;
    else if (r.mentionType === "absent") c.absent++;
    else c.unavailable++;
    if (r.noAnswer) c.noAnswer++;
    if (r.method === "api") c.api++;
    else c.manual++;
  }
  c.answered = c.linked + c.unlinked + c.absent;
  const days = rows.map((r) => r.observedOn).sort();
  return {
    key,
    ...c,
    citationRate: rate(c.linked, c.answered),
    mentionRate: rate(c.unlinked, c.answered),
    presenceRate: rate(c.linked + c.unlinked, c.answered),
    firstObserved: days[0] ?? null,
    lastObserved: days.at(-1) ?? null,
    status: c.answered > 0 ? "ok" : c.unavailable > 0 ? "unavailable_only" : "no_data",
  };
}

export function computeVisibility(observations: ObservationRow[], runs: RunRow[], range: { from: string; to: string; queryVersion?: number | null }): VisibilityReport {
  const inRange = (d: string) => d >= range.from && d <= range.to;
  const versionOk = (v: number | null) => range.queryVersion === undefined || range.queryVersion === null || v === range.queryVersion;
  const scoped = observations.filter((o) => versionOk(o.queryVersion));
  const counted = scoped.filter((o) => inRange(o.observedOn) && o.reviewState === "accepted");
  const providers = [...new Set(counted.map((o) => o.provider))].sort();
  const rs = runs.filter((r) => inRange(r.runOn));
  const planned = rs.reduce((n, r) => n + r.planned, 0);
  const collected = rs.reduce((n, r) => n + r.collected, 0);
  const unavailable = rs.reduce((n, r) => n + r.unavailable, 0);
  return {
    from: range.from,
    to: range.to,
    queryVersions: [...new Set(counted.map((o) => o.queryVersion).filter((v): v is number => v !== null))].sort((a, b) => a - b),
    overall: groupOf("all", counted),
    byProvider: providers.map((p) => groupOf(p, counted.filter((o) => o.provider === p))),
    coverage: { runs: rs.length, planned, collected, unavailable, missing: Math.max(0, planned - collected), share: rate(collected - unavailable, planned) },
    excluded: {
      pendingReview: scoped.filter((o) => inRange(o.observedOn) && o.reviewState === "pending_review").length,
      rejected: scoped.filter((o) => inRange(o.observedOn) && o.reviewState === "rejected").length,
      outsideRange: scoped.filter((o) => !inRange(o.observedOn)).length,
    },
    method: VISIBILITY_METHOD,
  };
}

/** "3 of 8 answered (38%)", or "no answered observation" — never a bare 0%. */
export function describeRate(r: Rate): string {
  return r.value === null ? "no answered observation" : `${r.numerator} of ${r.denominator} answered (${Math.round(r.value * 100)}%)`;
}
