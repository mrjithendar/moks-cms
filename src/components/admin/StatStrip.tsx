import type { ReactNode } from "react";

export type StripItem = { label: ReactNode; value: ReactNode; hint?: ReactNode };

/**
 * A page's figures in one framed strip instead of a card each (UI plan phase 5, D-336): two side by side on a phone,
 * all in one row from `sm` (or `cols` per row), split by hairlines. A figure that is not measured shows "—" or says so;
 * never a made-up number.
 */
export function StatStrip({ items, cols = 4, className = "mb-6", label = "Figures" }: { items: StripItem[]; cols?: 2 | 3 | 4 | 5 | 6; className?: string; label?: string }) {
  const wide = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4", 5: "sm:grid-cols-3 lg:grid-cols-5", 6: "sm:grid-cols-3 lg:grid-cols-6" }[cols];
  return (
    <dl aria-label={label} className={`grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line shadow-sm ${wide} ${className}`}>
      {items.map((it, i) => (
        <div key={i} className="min-w-0 bg-surface px-3.5 py-3 sm:px-4">
          <dt className="text-sm text-fg-muted">{it.label}</dt>
          <dd className="mt-0.5 text-xl font-semibold tracking-tight text-fg tabular-nums [overflow-wrap:anywhere] sm:text-2xl">{it.value}</dd>
          {it.hint && <dd className="mt-0.5 text-xs text-fg-muted">{it.hint}</dd>}
        </div>
      ))}
      {/* An odd count leaves an empty cell on a phone; fill it so the hairline grid stays whole. */}
      {items.length % 2 === 1 && <div aria-hidden="true" className="bg-surface sm:hidden" />}
    </dl>
  );
}
