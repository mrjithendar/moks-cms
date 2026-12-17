import { cannibalizationFix } from "../keywords";
import { fingerprint, type Candidate, type Evidence } from "../rules";
import { clamp01, logNorm } from "../scoring";
import { addDays } from "../sqlutil";
import type { AlgorithmChange } from "./algorithm-changes";
import type { Thresholds } from "./settings";

/**
 * KAN-222 (D-427): which pages need attention, from measured search performance. Pure: the caller loads the rows
 * (store.ts) and this decides. Everything is keyed by canonical page: a URL that redirects (Admin → Redirects, or the
 * site folder's config/redirects.json) is counted as the page it redirects to, so a URL migration merges history
 * instead of looking like a loss on the old address and a gain on the new one.
 *
 * Windows: `sustainWindows + 1` consecutive windows of `windowDays` (whole weeks) ending on the latest synced day; the
 * oldest is the baseline. Verdicts per page:
 *   ingestion_gap      a day inside the windows has no Search Console sync: nothing is judged (no finding);
 *   insufficient_data  the baseline window has too few clicks or impressions to judge;
 *   seasonal           every later window is lower, but the same windows a year earlier fell as much: no finding;
 *   sustained_loss     every later window is lower than the baseline by at least `dropRatio` (adjusted for the
 *                      year-earlier change when that history exists; otherwise "no seasonal baseline" is a reason);
 *   single_dip         only the latest window is lower: wait for the next window to confirm;
 *   no_loss            anything else.
 * Volatility (daily position spread in the latest window) is reported, and lowers a loss's confidence; on its own it
 * makes no suggestion. Overlapping search intent (cannibalisation): a query whose impressions in the latest window are
 * split across two or more canonical pages. A documented algorithm update whose dates overlap a decline is shown as a
 * possible correlation, never as a cause.
 */
export const ATTENTION_METHOD = "attention-v1";

export type SearchRow = { date: string; page: string; query?: string | null; country: string; device: string; clicks: number; impressions: number; position: number | null };
export type Ga4Row = { date: string; path: string; sessions: number; engagedSessions: number };
export type SerpRow = { query: string; date: string; device: string; position: number | null };
export type ArticleRef = { id: string; title: string };

export type DetectInput = {
  asOf: string | null;
  origin: string;
  pageRows: SearchRow[];
  queryRows: SearchRow[];
  /** Days with a Search Console sync (seo_gsc_daily_totals, web). */
  syncedDays: Set<string>;
  /** Old path → new path (no 410s, no external targets). */
  redirects: Map<string, string>;
  /** Canonical path → article. */
  articles: Map<string, ArticleRef>;
  ga4?: Ga4Row[];
  serp?: SerpRow[];
  algorithmChanges: AlgorithmChange[];
  thresholds: Thresholds;
};

export type Window = { start: string; end: string };
export type WindowMetric = Window & { clicks: number; impressions: number; ctr: number | null; position: number | null };
export type Verdict = "ingestion_gap" | "insufficient_data" | "seasonal" | "sustained_loss" | "single_dip" | "no_loss";
export type AffectedQuery = { query: string; baselineClicks: number; latestClicks: number; baselinePosition: number | null; latestPosition: number | null; serp?: { baseline: number | null; latest: number | null } };
export type Segment = { country: string; device: string; baselineClicks: number; latestClicks: number };
export type Annotation = { id: string; name: string; start: string; end: string; source: string; note: string };

export type PageEvaluation = {
  page: string;
  path: string;
  articleId: string | null;
  mergedFrom: string[];
  verdict: Verdict;
  windows: WindowMetric[];
  yearEarlier: WindowMetric[] | null;
  seasonalBaseline: boolean;
  adjustedDrop: number | null;
  drop: number | null;
  lostClicks: number;
  volatility: { sd: number | null; days: number; volatile: boolean };
  segments: Segment[];
  affectedQueries: AffectedQuery[];
  ga4: { baseline: number; latest: number } | null;
  annotations: Annotation[];
  reasons: string[];
  confidence: "high" | "medium" | "low";
  score: number;
};

export type CannibalPage = { page: string; articleId: string | null; clicks: number; impressions: number; share: number; position: number | null; daysTop: number };
export type Finding = {
  issueKey: string;
  kind: "sustained_loss" | "cannibalisation" | "volatility";
  page: string;
  articleId: string | null;
  query: string | null;
  score: number;
  confidence: "high" | "medium" | "low";
  baseline: Record<string, unknown>;
  affectedQueries: AffectedQuery[];
  reasons: string[];
  annotations: Annotation[];
  /** For a cannibalisation finding: the pages sharing the query. */
  pages?: CannibalPage[];
};

export type DetectResult = {
  asOf: string | null;
  windows: Window[];
  missingDays: string[];
  yearEarlierAvailable: boolean;
  evaluations: PageEvaluation[];
  findings: Finding[];
  /** Why nothing was judged, when that is the case for the whole scan. */
  note: string | null;
};

// --- URLs -------------------------------------------------------------------------------------------------------------

export function normPath(raw: string): string {
  let p = raw.split(/[?#]/)[0] || "/";
  try {
    p = decodeURI(p);
  } catch {
    /* keep as is */
  }
  if (!p.startsWith("/")) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, "") || "/";
  return p;
}

/** The path of a page URL (or path) as the site serves it. */
export function pathOfPage(page: string): string {
  try {
    return normPath(new URL(page).pathname);
  } catch {
    return normPath(page);
  }
}

/** Follows redirects (at most ten hops, stopping at a loop) to the page a path now lives at. */
export function canonicalPath(path: string, redirects: Map<string, string>): { path: string; via: string[] } {
  let cur = normPath(path);
  const via: string[] = [];
  const seen = new Set([cur]);
  for (let i = 0; i < 10; i++) {
    const next = redirects.get(cur);
    if (!next) break;
    const n = normPath(next);
    if (seen.has(n)) break;
    via.push(cur);
    seen.add(n);
    cur = n;
  }
  return { path: cur, via };
}

// --- Windows ------------------------------------------------------------------------------------------------------------

/** Oldest (the baseline) first, latest last; each `windowDays` long, the latest ending on `asOf`. */
export function windowsFor(asOf: string, t: Pick<Thresholds, "windowDays" | "sustainWindows">): Window[] {
  const out: Window[] = [];
  for (let i = t.sustainWindows; i >= 0; i--) out.push({ start: addDays(asOf, -(i + 1) * t.windowDays + 1), end: addDays(asOf, -i * t.windowDays) });
  return out;
}

const shift = (w: Window, days: number): Window => ({ start: addDays(w.start, days), end: addDays(w.end, days) });
/** 364 days: 52 whole weeks, so the year-earlier window holds the same weekdays. */
export const YEAR = 364;

export function daysIn(w: Window): string[] {
  const out: string[] = [];
  for (let d = w.start; d <= w.end; d = addDays(d, 1)) out.push(d);
  return out;
}

const missingIn = (span: Window, synced: Set<string>) => daysIn(span).filter((d) => !synced.has(d));

type Acc = { clicks: number; impressions: number; posW: number; posI: number };
const acc = (): Acc => ({ clicks: 0, impressions: 0, posW: 0, posI: 0 });
const add = (a: Acc, r: { clicks: number; impressions: number; position: number | null }) => {
  a.clicks += r.clicks;
  a.impressions += r.impressions;
  if (r.position !== null && r.impressions > 0) {
    a.posW += r.position * r.impressions;
    a.posI += r.impressions;
  }
};
const metricOf = (w: Window, a: Acc | undefined): WindowMetric => ({
  ...w,
  clicks: a?.clicks ?? 0,
  impressions: a?.impressions ?? 0,
  ctr: a && a.impressions > 0 ? a.clicks / a.impressions : null,
  position: a && a.posI > 0 ? a.posW / a.posI : null,
});
const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const n0 = (v: number) => Intl.NumberFormat("en").format(Math.round(v));

function windowIndex(date: string, ws: Window[]): number {
  for (let i = 0; i < ws.length; i++) if (date >= ws[i]!.start && date <= ws[i]!.end) return i;
  return -1;
}

const DEVICE = (d: string) => d.toLowerCase();
function inScope(r: SearchRow, t: Thresholds): boolean {
  if (t.markets.length && !t.markets.includes(r.country.toLowerCase())) return false;
  if (t.devices.length && !t.devices.includes(DEVICE(r.device) as Thresholds["devices"][number])) return false;
  return true;
}

function sd(values: number[]): number | null {
  if (values.length < 2) return null;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / (values.length - 1));
}

function overlaps(change: AlgorithmChange, from: string, to: string): boolean {
  const end = change.end ?? change.start;
  return change.start <= to && end >= from;
}

export const CORRELATION_NOTE = "Possible correlation only: the dates overlap. It is not evidence that the update caused the change.";

function annotationsFor(changes: AlgorithmChange[], from: string, to: string): Annotation[] {
  return changes
    .filter((c) => overlaps(c, from, to))
    .map((c) => ({ id: c.id, name: c.name, start: c.start, end: c.end ?? c.start, source: c.source, note: CORRELATION_NOTE }));
}

// --- Detection -----------------------------------------------------------------------------------------------------------

export function detectAttention(input: DetectInput): DetectResult {
  const t = input.thresholds;
  if (!input.asOf) return { asOf: null, windows: [], missingDays: [], yearEarlierAvailable: false, evaluations: [], findings: [], note: "Search Console has not synced yet." };
  const ws = windowsFor(input.asOf, t);
  const span: Window = { start: ws[0]!.start, end: input.asOf };
  const yws = ws.map((w) => shift(w, -YEAR));
  const ySpan: Window = { start: yws[0]!.start, end: yws.at(-1)!.end };
  const missingDays = missingIn(span, input.syncedDays);
  const yMissing = missingIn(ySpan, input.syncedDays);
  const gap = missingDays.length > t.maxMissingDays;
  const yearEarlierAvailable = yMissing.length <= t.maxMissingDays;
  const canon = new Map<string, { path: string; via: string[] }>();
  const canonOf = (page: string) => {
    let c = canon.get(page);
    if (!c) {
      c = canonicalPath(pathOfPage(page), input.redirects);
      canon.set(page, c);
    }
    return c;
  };
  const urlOf = (path: string) => `${input.origin.replace(/\/+$/, "")}${path}`;

  // Page totals per window, the year-earlier windows, segments and daily positions in the latest window.
  type P = { win: Acc[]; year: Acc[]; seg: Map<string, Acc[]>; daily: Map<string, Acc>; via: Set<string> };
  const pages = new Map<string, P>();
  const pageOf = (path: string) => {
    let p = pages.get(path);
    if (!p) {
      p = { win: ws.map(acc), year: yws.map(acc), seg: new Map(), daily: new Map(), via: new Set() };
      pages.set(path, p);
    }
    return p;
  };
  for (const r of input.pageRows) {
    if (!inScope(r, t)) continue;
    const c = canonOf(r.page);
    const i = windowIndex(r.date, ws);
    const y = windowIndex(r.date, yws);
    if (i < 0 && y < 0) continue;
    const p = pageOf(c.path);
    for (const v of c.via) p.via.add(v);
    if (y >= 0) add(p.year[y]!, r);
    if (i < 0) continue;
    add(p.win[i]!, r);
    const sk = `${r.country.toLowerCase()}|${DEVICE(r.device)}`;
    let s = p.seg.get(sk);
    if (!s) p.seg.set(sk, (s = ws.map(acc)));
    add(s[i]!, r);
    if (i === ws.length - 1) {
      let d = p.daily.get(r.date);
      if (!d) p.daily.set(r.date, (d = acc()));
      add(d, r);
    }
  }

  // Queries per canonical page and window (affected queries), and per query and day in the latest window (overlap).
  const pq = new Map<string, Map<string, Acc[]>>();
  const latestQuery = new Map<string, Map<string, Acc>>();
  const leaderDaily = new Map<string, Map<string, Map<string, number>>>();
  const last = ws.length - 1;
  for (const r of input.queryRows) {
    if (!r.query || !inScope(r, t)) continue;
    const i = windowIndex(r.date, ws);
    if (i < 0) continue;
    const c = canonOf(r.page);
    let qm = pq.get(c.path);
    if (!qm) pq.set(c.path, (qm = new Map()));
    let qa = qm.get(r.query);
    if (!qa) qm.set(r.query, (qa = ws.map(acc)));
    add(qa[i]!, r);
    if (i !== last) continue;
    let lq = latestQuery.get(r.query);
    if (!lq) latestQuery.set(r.query, (lq = new Map()));
    let a = lq.get(c.path);
    if (!a) lq.set(c.path, (a = acc()));
    add(a, r);
    let byDay = leaderDaily.get(r.query);
    if (!byDay) leaderDaily.set(r.query, (byDay = new Map()));
    let day = byDay.get(r.date);
    if (!day) byDay.set(r.date, (day = new Map()));
    day.set(c.path, (day.get(c.path) ?? 0) + r.impressions);
  }

  const ga4 = new Map<string, { baseline: number; latest: number }>();
  for (const r of input.ga4 ?? []) {
    const i = windowIndex(r.date, ws);
    if (i !== 0 && i !== last) continue;
    const c = canonicalPath(r.path, input.redirects).path;
    const g = ga4.get(c) ?? { baseline: 0, latest: 0 };
    if (i === 0) g.baseline += r.sessions;
    else g.latest += r.sessions;
    ga4.set(c, g);
  }

  const serpMean = (query: string, w: Window) => {
    const v = (input.serp ?? []).filter((s) => s.query === query && s.date >= w.start && s.date <= w.end && s.position !== null).map((s) => s.position!);
    return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };

  const lossFrom = addDays(ws[0]!.end, 1);
  const evaluations: PageEvaluation[] = [];
  for (const [path, p] of pages) {
    const windows = ws.map((w, i) => metricOf(w, p.win[i]));
    const yearEarlier = yearEarlierAvailable ? yws.map((w, i) => metricOf(w, p.year[i])) : null;
    const base = windows[0]!;
    const latest = windows[last]!;
    const article = input.articles.get(path) ?? null;
    const reasons: string[] = [];
    const mergedFrom = [...p.via].sort();
    for (const old of mergedFrom) reasons.push(`History of ${old} is counted here: it redirects to this page.`);

    const dailyPos = [...p.daily.values()].filter((d) => d.impressions >= 5 && d.posI > 0).map((d) => d.posW / d.posI);
    const spread = dailyPos.length >= t.minVolatilityDays ? sd(dailyPos) : null;
    const volatility = { sd: spread === null ? null : round(spread, 2), days: dailyPos.length, volatile: spread !== null && spread >= t.volatilityPositionSd };

    let verdict: Verdict;
    let drop: number | null = null;
    let adjustedDrop: number | null = null;
    let seasonalBaseline = false;
    if (gap) {
      verdict = "ingestion_gap";
      reasons.push(`Search Console has no sync for ${missingDays.length} day(s) inside the compared windows (${missingDays.slice(0, 5).join(", ")}${missingDays.length > 5 ? ", …" : ""}): nothing is judged until they are synced.`);
    } else if (base.clicks < t.minBaselineClicks || base.impressions < t.minBaselineImpressions) {
      verdict = "insufficient_data";
      reasons.push(`Too little data to judge: the baseline window had ${n0(base.clicks)} clicks and ${n0(base.impressions)} impressions (at least ${n0(t.minBaselineClicks)} and ${n0(t.minBaselineImpressions)} needed).`);
    } else {
      const later = windows.slice(1);
      const ratios = later.map((w) => w.clicks / base.clicks);
      drop = 1 - ratios.at(-1)!;
      const rawSustained = ratios.every((r) => r <= 1 - t.dropRatio);
      const yb = yearEarlier?.[0];
      let adjusted: number[] | null = null;
      if (yearEarlier && yb && yb.clicks >= t.minBaselineClicks) {
        seasonalBaseline = true;
        const yr = yearEarlier.slice(1).map((w) => w.clicks / yb.clicks);
        adjusted = ratios.map((r, i) => (yr[i]! > 0 ? r / yr[i]! : r));
        adjustedDrop = 1 - adjusted.at(-1)!;
      }
      const seq = windows.map((w) => n0(w.clicks)).join(" → ");
      if (rawSustained && adjusted && !adjusted.every((r) => r <= 1 - t.dropRatio)) {
        verdict = "seasonal";
        reasons.push(`Clicks fell (${seq}), but the same windows a year earlier fell as well (${yearEarlier!.map((w) => n0(w.clicks)).join(" → ")}): a seasonal change, not a loss.`);
      } else if (rawSustained) {
        verdict = "sustained_loss";
        reasons.push(`Clicks were lower in each of the ${later.length} windows after the baseline window: ${seq} (${pct(drop)} below the baseline ${base.start}..${base.end}).`);
        if (adjusted) reasons.push(`The same windows a year earlier went ${yearEarlier!.map((w) => n0(w.clicks)).join(" → ")}; adjusted for that, the latest window is ${pct(adjustedDrop!)} below the baseline.`);
        else reasons.push(yearEarlier ? "No seasonal baseline: too few clicks in the same windows a year earlier, so seasonality is not ruled out." : "No seasonal baseline: Search Console has no complete history for the same windows a year earlier, so seasonality is not ruled out.");
      } else if (ratios.at(-1)! <= 1 - t.dropRatio) {
        verdict = "single_dip";
        reasons.push(`Only the latest window is lower (${seq}): one dip is not a sustained loss. The next window confirms or clears it.`);
      } else {
        verdict = "no_loss";
      }
    }
    if (volatility.volatile) reasons.push(`Positions moved a lot from day to day in the latest window (standard deviation ${volatility.sd} positions over ${volatility.days} days): the change may not have settled.`);

    const segments: Segment[] = [...p.seg]
      .map(([k, a]) => ({ country: k.split("|")[0]!, device: k.split("|")[1]!, baselineClicks: a[0]!.clicks, latestClicks: a[last]!.clicks }))
      .filter((s) => s.baselineClicks > s.latestClicks)
      .sort((a, b) => b.baselineClicks - b.latestClicks - (a.baselineClicks - a.latestClicks))
      .slice(0, 5);
    const affectedQueries: AffectedQuery[] = [...(pq.get(path) ?? new Map<string, Acc[]>())]
      .map(([query, a]) => {
        const b = metricOf(ws[0]!, a[0]);
        const l = metricOf(ws[last]!, a[last]);
        const serpB = serpMean(query, ws[0]!);
        const serpL = serpMean(query, ws[last]!);
        return {
          query,
          baselineClicks: b.clicks,
          latestClicks: l.clicks,
          baselinePosition: b.position === null ? null : round(b.position),
          latestPosition: l.position === null ? null : round(l.position),
          ...(serpB !== null || serpL !== null ? { serp: { baseline: serpB, latest: serpL } } : {}),
        };
      })
      .filter((q) => q.baselineClicks > q.latestClicks)
      .sort((a, b) => b.baselineClicks - b.latestClicks - (a.baselineClicks - a.latestClicks) || a.query.localeCompare(b.query))
      .slice(0, t.maxAffectedQueries);
    const g = ga4.get(path) ?? null;
    const annotations = verdict === "sustained_loss" || verdict === "single_dip" ? annotationsFor(input.algorithmChanges, lossFrom, input.asOf) : [];
    if (verdict === "sustained_loss") {
      if (segments[0]) reasons.push(`Most of the loss is in ${segments[0].country.toUpperCase()} on ${segments[0].device} (${n0(segments[0].baselineClicks)} → ${n0(segments[0].latestClicks)} clicks).`);
      if (affectedQueries.length) reasons.push(`Queries that lost the most clicks: ${affectedQueries.map((q) => `"${q.query}" (${n0(q.baselineClicks)} → ${n0(q.latestClicks)})`).join(", ")}.`);
      if (g) reasons.push(`Google Analytics organic sessions on this page: ${n0(g.baseline)} in the baseline window, ${n0(g.latest)} in the latest.`);
      for (const a of annotations) reasons.push(`"${a.name}" (${a.start}..${a.end}) overlaps the decline. ${CORRELATION_NOTE}`);
    }
    let level = seasonalBaseline ? 2 : 1;
    if (volatility.volatile) level--;
    if (base.clicks < 3 * t.minBaselineClicks) level--;
    const confidence = level >= 2 ? "high" : level === 1 ? "medium" : "low";
    evaluations.push({
      page: urlOf(path),
      path,
      articleId: article?.id ?? null,
      mergedFrom,
      verdict,
      windows,
      yearEarlier,
      seasonalBaseline,
      adjustedDrop: adjustedDrop === null ? null : round(adjustedDrop, 4),
      drop: drop === null ? null : round(drop, 4),
      lostClicks: Math.max(0, base.clicks - latest.clicks),
      volatility,
      segments,
      affectedQueries,
      ga4: g,
      annotations,
      reasons,
      confidence,
      score: 0,
    });
  }

  // Ranking: lost clicks (log-scaled against the largest loss) and the (seasonally adjusted) drop, weighed by confidence.
  const CONF = { high: 1, medium: 0.8, low: 0.6 } as const;
  const maxLost = Math.max(1, ...evaluations.filter((e) => e.verdict === "sustained_loss").map((e) => e.lostClicks));
  for (const e of evaluations) if (e.verdict === "sustained_loss") e.score = round(clamp01((0.5 * logNorm(e.lostClicks, maxLost) + 0.5 * clamp01(e.adjustedDrop ?? e.drop ?? 0)) * CONF[e.confidence]), 4);

  const findings: Finding[] = [];
  for (const e of evaluations) {
    const baseline = { windows: e.windows, yearEarlier: e.yearEarlier, seasonalBaseline: e.seasonalBaseline, drop: e.drop, adjustedDrop: e.adjustedDrop, lostClicks: e.lostClicks, segments: e.segments, ga4: e.ga4, mergedFrom: e.mergedFrom, volatility: e.volatility };
    if (e.verdict === "sustained_loss") findings.push({ issueKey: fingerprint("content_decay", e.articleId ?? e.page), kind: "sustained_loss", page: e.page, articleId: e.articleId, query: null, score: e.score, confidence: e.confidence, baseline, affectedQueries: e.affectedQueries, reasons: e.reasons, annotations: e.annotations });
    else if (e.volatility.volatile && e.verdict !== "ingestion_gap" && e.verdict !== "insufficient_data")
      findings.push({ issueKey: fingerprint("ranking_volatility", "attention", e.articleId ?? e.page), kind: "volatility", page: e.page, articleId: e.articleId, query: null, score: 0, confidence: "low", baseline, affectedQueries: [], reasons: e.reasons, annotations: [] });
  }

  // Overlapping search intent: one query, two or more canonical pages each with a real share of its impressions.
  if (!gap) {
    const cands: Finding[] = [];
    const lw = ws[last]!;
    for (const [query, byPage] of latestQuery) {
      const total = [...byPage.values()].reduce((s, a) => s + a.impressions, 0);
      if (total < t.cannibalMinImpressions) continue;
      const days = [...(leaderDaily.get(query) ?? new Map<string, Map<string, number>>())].sort(([a], [b]) => a.localeCompare(b));
      const leaders = days.map(([, m]) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0]);
      let switches = 0;
      for (let i = 1; i < leaders.length; i++) if (leaders[i] !== leaders[i - 1]) switches++;
      const split: CannibalPage[] = [...byPage]
        .map(([path, a]) => ({ page: urlOf(path), articleId: input.articles.get(path)?.id ?? null, clicks: a.clicks, impressions: a.impressions, share: round(a.impressions / total, 4), position: a.posI > 0 ? round(a.posW / a.posI) : null, daysTop: leaders.filter((l) => l === path).length }))
        .sort((a, b) => b.impressions - a.impressions || a.page.localeCompare(b.page));
      const competing = split.filter((s) => s.share >= t.cannibalMinShare);
      if (competing.length < 2) continue;
      const fix = cannibalizationFix(competing);
      const ranked = competing.every((c) => c.position !== null && c.position <= 20);
      const confidence: Finding["confidence"] = total < 2 * t.cannibalMinImpressions ? "low" : ranked && switches >= 2 ? "high" : "medium";
      const leader = competing[0]!;
      const reasons = [
        `"${query}" had ${n0(total)} impressions in ${lw.start}..${lw.end}, split across ${competing.length} of your pages: ${competing.map((c) => `${pathOfPage(c.page)} ${pct(c.share)}${c.position !== null ? ` at position ${c.position}` : ""}, ${n0(c.clicks)} clicks`).join("; ")}.`,
        switches > 0 ? `The page Google showed most changed ${switches} time(s) over the window.` : "The same page led on every day; the others still took a share.",
        fix.why,
      ];
      cands.push({
        issueKey: fingerprint("cannibalization", "attention", query),
        kind: "cannibalisation",
        page: leader.page,
        articleId: leader.articleId,
        query,
        score: round(clamp01((1 - leader.share) * 2) * ({ high: 1, medium: 0.8, low: 0.6 } as const)[confidence], 4),
        confidence,
        baseline: { window: lw, total, leaderSwitches: switches, action: fix.action },
        affectedQueries: [],
        reasons,
        annotations: [],
        pages: split,
      });
    }
    const maxTotal = Math.max(1, ...cands.map((c) => Number(c.baseline.total)));
    for (const c of cands) c.score = round(clamp01(0.5 * c.score + 0.5 * logNorm(Number(c.baseline.total), maxTotal)), 4);
    findings.push(...cands);
  }

  findings.sort((a, b) => b.score - a.score || a.issueKey.localeCompare(b.issueKey));
  evaluations.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return {
    asOf: input.asOf,
    windows: ws,
    missingDays,
    yearEarlierAvailable,
    evaluations,
    findings,
    note: gap ? `Search Console is missing ${missingDays.length} day(s) inside the compared windows: no page is judged until they are synced.` : null,
  };
}

// --- Suggestions --------------------------------------------------------------------------------------------------------

const range = (w: Window) => `${w.start}..${w.end}`;

/**
 * The suggestions a scan makes: sustained losses and overlapping search intent, highest score first, at most
 * `maxSuggestions`. Each keeps the fingerprint of its issue on every scan (a loss shares the decay rule's, so the two
 * never make two suggestions for one page). Wording is a proposal for a person; nothing is rewritten or published.
 */
export function suggestionsOf(r: DetectResult, t: Thresholds, methodLabel: string): Candidate[] {
  const out: Candidate[] = [];
  const losses = r.findings.filter((f) => f.kind === "sustained_loss");
  const maxLost = Math.max(1, ...losses.map((f) => Number(f.baseline.lostClicks ?? 0)));
  for (const f of r.findings) {
    if (out.length >= t.maxSuggestions) break;
    if (f.kind === "volatility") continue;
    const method: Evidence = { metric: "attention_method", period: "current", value: f.score, valueText: methodLabel, source: "rule", detail: { issueKey: f.issueKey } };
    const reasons: Evidence[] = f.reasons.map((text) => ({ metric: "reason", period: "current", value: null, valueText: text, source: "rule" }));
    const notes: Evidence[] = f.annotations.map((a) => ({ metric: "algorithm_update", period: `${a.start}..${a.end}`, value: null, valueText: `${a.name}: ${a.note}`, source: "rule", detail: { source: a.source } }));
    if (f.kind === "sustained_loss") {
      const b = f.baseline as { windows: WindowMetric[]; yearEarlier: WindowMetric[] | null; drop: number | null; adjustedDrop: number | null; lostClicks: number; ga4: { baseline: number; latest: number } | null };
      const ev: Evidence[] = [
        method,
        ...b.windows.map((w, i): Evidence => ({ metric: "clicks", period: range(w), value: w.clicks, source: "gsc", basis: "actual", detail: { window: i === 0 ? "baseline" : i === b.windows.length - 1 ? "latest" : "later", impressions: w.impressions, position: w.position } })),
        ...(b.yearEarlier ?? []).map((w): Evidence => ({ metric: "clicks", period: range(w), value: w.clicks, source: "gsc", basis: "actual", detail: { yearEarlier: true } })),
        { metric: "click_change", period: "latest vs baseline window", value: b.drop === null ? null : -b.drop, source: "gsc", basis: "actual" },
        ...(b.adjustedDrop !== null ? [{ metric: "click_change", period: "adjusted for the year-earlier change", value: -b.adjustedDrop, source: "rule" as const, basis: "estimate" as const }] : [{ metric: "seasonal_baseline", period: "year earlier", value: null, valueText: "none", source: "gsc" as const, basis: "missing" as const }]),
        ...f.affectedQueries.map((q): Evidence => ({ metric: "affected_query", period: "baseline → latest window", value: q.latestClicks - q.baselineClicks, valueText: `"${q.query}": ${q.baselineClicks} → ${q.latestClicks} clicks`, source: "gsc", basis: "actual", detail: { ...q } })),
        ...f.affectedQueries.filter((q) => q.serp).map((q): Evidence => ({ metric: "serp_position", period: "baseline → latest window", value: q.serp!.latest, valueText: `"${q.query}": ${q.serp!.baseline ?? "—"} → ${q.serp!.latest ?? "—"}`, source: "dataforseo", basis: "actual" })),
        ...(b.ga4 ? [{ metric: "organic_sessions", period: "baseline → latest window", value: b.ga4.latest, valueText: `${b.ga4.baseline} → ${b.ga4.latest}`, source: "ga4" as const, basis: "actual" as const }] : []),
        ...notes,
        ...reasons,
      ];
      out.push({
        fingerprint: f.issueKey,
        category: "content_decay",
        ruleKey: "content_decay.sustained",
        articleId: f.articleId,
        url: f.page,
        query: null,
        problem: f.reasons.find((x) => x.startsWith("Clicks were lower")) ?? "Clicks fell in consecutive windows.",
        proposedAction:
          "Refresh, do not rewrite: check the queries that lost clicks (listed below) against what ranks above the page now, bring facts, versions and examples up to date, and keep the URL. Nothing is changed until a person edits the article.",
        evidence: ev,
        inputs: { searchOpportunity: logNorm(b.lostClicks, maxLost), trend: clamp01(b.adjustedDrop ?? b.drop ?? 0), relevance: f.articleId ? 1 : 0.5, effort: 0.4 },
        confidence: f.confidence,
        expectedImpact: "Not a forecast. A refresh can recover visibility lost to staleness; it cannot offset falling demand or a competitor's better answer.",
      });
    } else {
      const pages = f.pages ?? [];
      const action = String(f.baseline.action ?? "differentiate");
      out.push({
        fingerprint: f.issueKey,
        category: "cannibalization",
        ruleKey: "cannibalization.shared_query",
        articleId: f.articleId,
        url: f.page,
        query: f.query,
        problem: f.reasons[0] ?? `"${f.query}" is split across several of your pages.`,
        proposedAction:
          action === "consolidate"
            ? "Decide which page should answer this query. If you merge them, keep the stronger page, move what is missing into it and add a redirect by hand. Nothing is merged or redirected automatically."
            : action === "link"
              ? "Link the weaker page to the stronger one with a descriptive anchor, so it is clear which page answers this query."
              : "Give each page its own angle (title, headings, introduction) so each answers a different query.",
        evidence: [
          method,
          ...pages.map((p): Evidence => ({ metric: "query_share", period: range(f.baseline.window as Window), value: p.share, valueText: `${pathOfPage(p.page)}: ${pct(p.share)} of impressions, ${p.clicks} clicks${p.position !== null ? `, position ${p.position}` : ""}`, source: "gsc", basis: "actual", detail: { ...p } })),
          { metric: "leader_switches", period: range(f.baseline.window as Window), value: Number(f.baseline.leaderSwitches ?? 0), source: "gsc", basis: "actual" },
          ...reasons,
        ],
        inputs: { searchOpportunity: f.score, relevance: f.articleId ? 1 : 0.5, effort: action === "consolidate" ? 0.7 : 0.5 },
        confidence: f.confidence,
        expectedImpact: "Not a forecast. Making one page clearly answer the query usually steadies which page ranks; it does not promise a position.",
      });
    }
  }
  return out;
}
