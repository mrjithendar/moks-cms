import { z } from "zod";
import type { Cell, RawRecord, Summary } from "../benchmark/analysis";

/**
 * Charts of a validated benchmark summary (KAN-215, D-420). Pure and deterministic: the same summary and selection
 * give the same SVG bytes. Every bar carries its unit and its sample count; a statistic the summary did not report
 * (too few samples) is drawn as "not reported", never estimated. Before a chart is kept its values are recomputed
 * from the raw records (`verifyAgainstRaw`), independently of the analysis code.
 */

export const CHART_METRICS = { billedMs: "ms", durationMs: "ms", clientMs: "ms", initMs: "ms", maxMemoryMb: "MB" } as const;
export type ChartMetric = keyof typeof CHART_METRICS;
const METRIC_LABEL: Record<ChartMetric, string> = {
  billedMs: "billed duration",
  durationMs: "function duration",
  clientMs: "client round trip",
  initMs: "cold-start initialisation",
  maxMemoryMb: "peak memory",
};
const STAT_LABEL = { p50: "median (p50)", p95: "p95", mean: "mean" } as const;
const RUNTIME_LABEL = { go: "Go", py: "Python" } as const;
const COLOURS = { go: "#0e7490", py: "#b45309" } as const;

export const chartBase = z
  .object({
    summaryId: z.string().uuid(),
    metric: z.enum(Object.keys(CHART_METRICS) as [ChartMetric, ...ChartMetric[]]),
    statistic: z.enum(["p50", "p95", "mean"]),
    start: z.enum(["warm", "cold"]),
    payload: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  })
  .strict();
export const chartInput = chartBase.refine((v) => v.metric !== "initMs" || v.start === "cold", { message: "Initialisation exists only for cold starts." });
export type ChartRequest = z.infer<typeof chartInput>;

export type ChartPoint = { runtime: "go" | "py"; memoryMb: number; payload: string; value: number | null; n: number; ci95: [number, number] | null; note: string | null };
export type ChartData = {
  metric: ChartMetric;
  statistic: "p50" | "p95" | "mean";
  start: "warm" | "cold";
  unit: string;
  title: string;
  points: ChartPoint[];
};

function pick(cell: Cell, metric: ChartMetric, stat: "p50" | "p95" | "mean"): { value: number | null; n: number; ci95: [number, number] | null; note: string | null } {
  const d = metric === "initMs" ? cell.initMs : cell[metric];
  if (!d) return { value: null, n: 0, ci95: null, note: "no data" };
  const value = d[stat];
  const ci95 = stat === "mean" ? d.meanCi95 : stat === "p50" ? d.p50Ci95 : d.p95Ci95;
  const note = value === null ? (d.n === 0 ? "no samples" : `${STAT_LABEL[stat]} not reported with ${d.n} samples`) : null;
  return { value, n: d.n, ci95, note };
}

/** The values a chart plots, taken from the summary only. */
export function chartData(summary: Summary, req: ChartRequest): ChartData {
  const payloads = req.payload ? [req.payload] : summary.configuration.payloads;
  const cells = summary.cells.filter((c) => c.start === req.start && payloads.includes(c.payload));
  if (!cells.length) throw new Error("The summary has no cells for this selection.");
  const points = cells.map((c) => ({ runtime: c.runtime as "go" | "py", memoryMb: c.memoryMb, payload: c.payload, ...pick(c, req.metric, req.statistic) }));
  points.sort((a, b) => a.memoryMb - b.memoryMb || a.payload.localeCompare(b.payload) || a.runtime.localeCompare(b.runtime));
  const title = `${req.start === "warm" ? "Warm" : "Cold"}-start ${METRIC_LABEL[req.metric]}, ${STAT_LABEL[req.statistic]}, ${CHART_METRICS[req.metric]}`;
  return { metric: req.metric, statistic: req.statistic, start: req.start, unit: CHART_METRICS[req.metric], title, points };
}

// --- independent recomputation from the raw records -------------------------------------------------------------

function q7(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const h = (s.length - 1) * p;
  const lo = Math.floor(h);
  const a = s[lo] ?? 0;
  const b = s[Math.min(lo + 1, s.length - 1)] ?? a;
  return a + (h - lo) * (b - a);
}

export type Mismatch = { runtime: string; memoryMb: number; payload: string; chart: number | null; raw: number | null; chartN: number; rawN: number };

/**
 * Recompute every plotted value from the raw records (successful, timed records whose observed start matches), with
 * its own quantile and mean, and list where the chart differs by more than the summary's rounding (0.01 of the unit)
 * or counts a different number of samples. An empty list means the chart matches the raw metrics.
 */
export function verifyAgainstRaw(data: ChartData, records: readonly RawRecord[]): Mismatch[] {
  const out: Mismatch[] = [];
  for (const p of data.points) {
    const sample = records
      .filter((r) => r.status === "ok" && r.outputDigest === r.expectedDigest && r.billedMs !== undefined && r.durationMs !== undefined && r.maxMemoryMb !== undefined)
      .filter((r) => r.memoryMb === p.memoryMb && r.payload === p.payload && r.runtime === p.runtime)
      .filter((r) => (r.initMs !== undefined && r.initMs !== null ? "cold" : "warm") === data.start)
      .map((r) => Number(r[data.metric]))
      .filter((x) => Number.isFinite(x));
    let raw: number | null = null;
    if (p.value !== null && sample.length) raw = data.statistic === "mean" ? sample.reduce((a, b) => a + b, 0) / sample.length : q7(sample, data.statistic === "p50" ? 0.5 : 0.95);
    const differs = p.value === null ? false : raw === null || Math.abs(raw - p.value) > 0.01;
    if (differs || sample.length !== p.n) out.push({ runtime: p.runtime, memoryMb: p.memoryMb, payload: p.payload, chart: p.value, raw: raw === null ? null : Math.round(raw * 1000) / 1000, chartN: p.n, rawN: sample.length });
  }
  return out;
}

// --- drawing ----------------------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2)).replace(/\.?0+$/, "");

function niceMax(x: number): number {
  if (x <= 0) return 1;
  const e = 10 ** Math.floor(Math.log10(x));
  return [1, 2, 2.5, 5, 10].map((m) => m * e).find((m) => m >= x) ?? 10 * e;
}

/** Alt text: what the chart shows, in words, with every value, unit and sample count. */
export function altText(d: ChartData): string {
  const parts = d.points.map((p) => `${RUNTIME_LABEL[p.runtime]} ${p.memoryMb} MB ${p.payload}: ${p.value === null ? `not reported (n=${p.n})` : `${fmt(p.value)} ${d.unit} (n=${p.n})`}`);
  return `Bar chart. ${d.title}, Go and Python by memory size and payload. ${parts.join("; ")}.`.slice(0, 2000);
}

export function caption(d: ChartData, source: { runId: string; summaryId: string; analysisVersion: string }): string {
  return `${d.title}. Bars show n, the number of samples per cell; whiskers are 95% intervals where reported. Source: Lab run ${source.runId}, summary ${source.summaryId} (${source.analysisVersion}).`;
}

/** The SVG, a grouped bar chart: one group per memory size and payload, one bar per runtime. */
export function renderChart(d: ChartData, captionText: string): string {
  const groups: { key: string; label: string; bars: ChartPoint[] }[] = [];
  for (const p of d.points) {
    const key = `${p.memoryMb}|${p.payload}`;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push((g = { key, label: `${p.memoryMb} MB · ${p.payload}`, bars: [] }));
    g.bars.push(p);
  }
  const top = Math.max(0, ...d.points.flatMap((p) => [p.value ?? 0, p.ci95?.[1] ?? 0]));
  const ymax = niceMax(top * 1.1);
  const left = 64;
  const plotTop = 56;
  const plotH = 260;
  const barW = 34;
  const gap = 6;
  const groupW = 2 * barW + gap + 40;
  const width = Math.max(480, left + groups.length * groupW + 24);
  const height = plotTop + plotH + 96;
  const y = (v: number) => plotTop + plotH - (v / ymax) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * ymax);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="t d">`);
  out.push(`<title id="t">${esc(d.title)}</title><desc id="d">${esc(altText(d))}</desc>`);
  out.push(`<rect width="${width}" height="${height}" fill="#ffffff"/>`);
  out.push(`<g font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" fill="#0f172a">`);
  out.push(`<text x="${left}" y="28" font-size="15" font-weight="600">${esc(d.title)}</text>`);
  out.push(`<text x="16" y="${plotTop + plotH / 2}" font-size="12" transform="rotate(-90 16 ${plotTop + plotH / 2})" text-anchor="middle">${esc(d.unit)}</text>`);
  for (const t of ticks) {
    out.push(`<line x1="${left}" x2="${width - 16}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="#e2e8f0"/>`);
    out.push(`<text x="${left - 8}" y="${(y(t) + 4).toFixed(1)}" font-size="11" text-anchor="end">${fmt(t)}</text>`);
  }
  groups.forEach((g, gi) => {
    const gx = left + 20 + gi * groupW;
    g.bars.forEach((b, bi) => {
      const x = gx + bi * (barW + gap);
      if (b.value === null) {
        out.push(`<text x="${x + barW / 2}" y="${plotTop + plotH - 6}" font-size="10" text-anchor="middle" fill="#64748b">n/r</text>`);
      } else {
        out.push(`<rect x="${x}" y="${y(b.value).toFixed(1)}" width="${barW}" height="${(plotTop + plotH - y(b.value)).toFixed(1)}" fill="${COLOURS[b.runtime]}"/>`);
        if (b.ci95) {
          const cx = x + barW / 2;
          out.push(`<path d="M${cx} ${y(b.ci95[0]).toFixed(1)}V${y(b.ci95[1]).toFixed(1)}M${cx - 6} ${y(b.ci95[0]).toFixed(1)}H${cx + 6}M${cx - 6} ${y(b.ci95[1]).toFixed(1)}H${cx + 6}" stroke="#0f172a" fill="none"/>`);
        }
        out.push(`<text x="${x + barW / 2}" y="${(y(b.ci95 ? b.ci95[1] : b.value) - 6).toFixed(1)}" font-size="10" text-anchor="middle">${fmt(b.value)}</text>`);
      }
      out.push(`<text x="${x + barW / 2}" y="${plotTop + plotH + 14}" font-size="10" text-anchor="middle" fill="#334155">n=${b.n}</text>`);
    });
    out.push(`<text x="${gx + barW + gap / 2}" y="${plotTop + plotH + 32}" font-size="11" text-anchor="middle">${esc(g.label)}</text>`);
  });
  const ly = plotTop + plotH + 56;
  (["go", "py"] as const).forEach((r, i) => {
    out.push(`<rect x="${left + i * 110}" y="${ly - 10}" width="12" height="12" fill="${COLOURS[r]}"/><text x="${left + i * 110 + 18}" y="${ly}" font-size="12">${RUNTIME_LABEL[r]}</text>`);
  });
  out.push(`<text x="${left}" y="${ly + 24}" font-size="10" fill="#475569">${esc(captionText.slice(0, 220))}</text>`);
  out.push(`</g></svg>`);
  return out.join("");
}
