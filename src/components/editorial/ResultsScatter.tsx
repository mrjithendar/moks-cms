/**
 * Editorial → Results (D-216): each article's predicted topic score against its 28-day Search Console clicks. One
 * series in the site accent (no legend), drawn as server-rendered SVG like components/seo/Charts.tsx: recessive grid,
 * 8 px dots with a 2 px surface ring so overlapping dots stay apart, a hit target larger than the dot with a hover
 * title, and every dot a link to its row in the articles table, which is the chart's table equivalent.
 */

export type ScatterPoint = { id: string; title: string; predicted: number; clicks: number };

const fmt = (v: number) => (Math.abs(v) >= 1000 ? Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v) : Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(v));

/** A round upper bound for the clicks axis (1, 2, 5 × 10^n), so the ticks are readable numbers. */
export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

export function ResultsScatter({ points }: { points: ScatterPoint[] }) {
  if (points.length < 2) return <p className="text-sm text-fg-subtle">The chart needs two articles with a predicted score and 28 days of clicks{points.length ? " (one so far)" : ""}.</p>;
  const w = 640;
  const h = 260;
  const pad = { l: 48, r: 16, t: 12, b: 40 };
  const max = niceMax(Math.max(...points.map((p) => p.clicks)));
  const x = (v: number) => pad.l + v * (w - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / max) * (h - pad.t - pad.b);
  const yTicks = [0, max / 2, max];
  const xTicks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <figure>
      {/* Never narrower than 30rem (the axis text stays readable on a phone: the frame scrolls sideways), never wider than 48rem. */}
      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${w} ${h}`} className="h-auto w-full min-w-[30rem] max-w-3xl" role="img" aria-label={`Predicted topic score against clicks in the first 28 days, ${points.length} articles. The articles table below lists the same numbers.`}>
          {yTicks.map((t) => (
            <g key={`y${t}`}>
              <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} stroke="var(--color-line)" strokeWidth={1} />
              <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--color-fg-subtle)">
                {fmt(t)}
              </text>
            </g>
          ))}
          {xTicks.map((t) => (
            <text key={`x${t}`} x={x(t)} y={h - pad.b + 16} textAnchor={t === 0 ? "start" : t === 1 ? "end" : "middle"} fontSize={11} fill="var(--color-fg-subtle)">
              {Math.round(t * 100)}%
            </text>
          ))}
          <text x={(pad.l + w - pad.r) / 2} y={h - 4} textAnchor="middle" fontSize={11} fill="var(--color-fg-muted)">
            Predicted topic score
          </text>
          <text x={12} y={(pad.t + h - pad.b) / 2} textAnchor="middle" fontSize={11} fill="var(--color-fg-muted)" transform={`rotate(-90 12 ${(pad.t + h - pad.b) / 2})`}>
            Clicks, first 28 days
          </text>
          {points.map((p) => (
            <a key={p.id} href={`#result-${p.id}`} aria-label={`${p.title}: predicted ${Math.round(p.predicted * 100)}%, ${fmt(p.clicks)} clicks`} className="group">
              {/* Hit target larger than the dot. */}
              <circle cx={x(p.predicted)} cy={y(p.clicks)} r={12} fill="transparent">
                <title>{`${p.title}\npredicted ${Math.round(p.predicted * 100)}% · ${fmt(p.clicks)} clicks in 28 days`}</title>
              </circle>
              <circle cx={x(p.predicted)} cy={y(p.clicks)} r={5} fill="var(--color-accent)" stroke="var(--color-surface)" strokeWidth={2} pointerEvents="none" className="group-hover:[r:7] group-focus-visible:[r:7]" />
            </a>
          ))}
        </svg>
      </div>
      <figcaption className="mt-1 text-xs text-fg-subtle">Each dot is an article; select one to jump to its row. Dots up and to the left did better than predicted.</figcaption>
    </figure>
  );
}
