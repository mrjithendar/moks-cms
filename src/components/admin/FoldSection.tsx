import type { ReactNode } from "react";

/**
 * A long page section folded under its heading (UI plan phase 5, D-336), so a page of many sections reads as a list of
 * headings on a phone and each opens in place. `open` starts it open (the section a link points at). The summary is a
 * 44px row; the heading stays an h2 for the page outline.
 */
export function FoldSection({ title, description, children, id, open = false, count }: { title: string; description?: ReactNode; children: ReactNode; id?: string; open?: boolean; count?: number }) {
  return (
    <details id={id} open={open} className="group mb-4 scroll-mt-24 rounded-xl border border-line bg-surface shadow-xs">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 [&::-webkit-details-marker]:hidden">
        <h2 className="min-w-0 text-base font-semibold text-fg [overflow-wrap:anywhere]">
          {title}
          {count !== undefined && <span className="ml-2 rounded-full bg-surface-sunken px-2 py-0.5 text-xs font-semibold text-fg-muted tabular-nums">{count}</span>}
        </h2>
        <span aria-hidden="true" className="shrink-0 text-fg-subtle transition-transform group-open:rotate-180">⌄</span>
      </summary>
      <div className="border-t border-line px-4 py-4">
        {description && <p className="mb-3 text-sm text-fg-muted">{description}</p>}
        {children}
      </div>
    </details>
  );
}
