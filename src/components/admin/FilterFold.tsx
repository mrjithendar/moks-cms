"use client";

import Link from "@/components/admin/AdminLink";
import { useId, useState, type ReactNode } from "react";

export type ActiveFilter = { label: string; href: string };

/**
 * A list's filter bar that folds on a phone (UI plan phase 1b, D-332). Below 640px only a "Filters (n active)" button
 * shows, and the bar opens in place under it; from 640px the bar is always shown, as before. The filters in use are
 * chips under the bar at every width, each removing its own filter (a link to the list without it), with "Clear all"
 * when `clearHref` is given. Chips are 40px tall, so a thumb hits them. `count` stands in for `active` when the page
 * draws its own chips (the keyword report's FilterChips).
 */
export function FilterFold({ active = [], count, clearHref, label = "Filters", className = "mb-6", children }: { active?: ActiveFilter[]; count?: number; clearHref?: string; label?: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const n = count ?? active.length;
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="mb-2 inline-flex min-h-11 items-center gap-2 rounded-lg border border-line-strong bg-surface px-4 text-sm font-semibold text-fg sm:hidden"
      >
        {label}
        {n > 0 && <span className="rounded-full bg-accent-soft px-2 text-xs font-semibold text-accent-text">{n} active</span>}
        <span aria-hidden="true" className={`text-fg-subtle transition-transform ${open ? "rotate-180" : ""}`}>
          ⌄
        </span>
      </button>
      <div id={id} className={`${open ? "" : "max-sm:hidden"} [&_form]:mb-0`}>
        {children}
      </div>
      {active.length > 0 && (
        <ul aria-label="Active filters" className="mt-3 flex flex-wrap gap-2">
          {active.map((f) => (
            <li key={f.label}>
              <Link prefetch={false} href={f.href} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-surface-muted px-3.5 text-sm text-fg hover:border-line-strong">
                {f.label} <span aria-hidden="true">✕</span>
                <span className="sr-only"> (remove this filter)</span>
              </Link>
            </li>
          ))}
          {clearHref && active.length > 1 && (
            <li>
              <Link prefetch={false} href={clearHref} className="inline-flex min-h-10 items-center px-2 text-sm text-fg-muted underline">
                Clear all
              </Link>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
