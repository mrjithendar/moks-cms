"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

export type Tab = { id: string; label: string; href: string; count?: number };

const STYLE = {
  // The editorial calendar's own tabs.
  primary: { row: "gap-1 border-b border-line", tab: "min-h-11 gap-2 border-b-2 px-3 text-sm font-medium", on: "border-accent text-fg", off: "border-transparent text-fg-muted hover:text-fg" },
  // A tab's tabs (Settings → Content settings, Keywords…; Content settings → Topic discovery…).
  secondary: { row: "gap-0.5 border-b border-line", tab: "min-h-10 gap-1.5 border-b-2 px-2 text-sm", on: "border-accent font-medium text-fg", off: "border-transparent text-fg-muted hover:text-fg" },
  // The sections of one settings group: small segmented tabs.
  pill: { row: "gap-1.5 pb-1", tab: "min-h-8 rounded-md px-2.5 text-xs font-medium", on: "bg-accent-soft text-accent-text", off: "text-fg-muted hover:bg-surface-sunken hover:text-fg" },
} as const;

/**
 * One row of tabs (links). It never wraps: where it does not fit (a phone, or beside the sidebar on a tablet) it scrolls
 * sideways and brings the current tab into view. `dividerBefore`: a thin line before that tab (filters | pages).
 */
export function TabRow({ label, tabs, current, variant = "primary", dividerBefore, className = "mb-4" }: { label: string; tabs: Tab[]; current?: string; variant?: keyof typeof STYLE; dividerBefore?: string; className?: string }) {
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = row.current;
    const cur = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && cur && cur.offsetLeft + cur.offsetWidth > el.clientWidth) el.scrollLeft = cur.offsetLeft - 16;
  }, [current]);
  const s = STYLE[variant];
  return (
    <nav ref={row} aria-label={label} className={`relative flex items-center overflow-x-auto ${s.row} ${className}`}>
      {tabs.map((t) => (
        <span key={t.id} className="contents">
          {t.id === dividerBefore && <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-line-strong" />}
          <Link href={t.href} aria-current={t.id === current ? "page" : undefined} className={`inline-flex shrink-0 items-center whitespace-nowrap ${s.tab} ${t.id === current ? s.on : s.off}`}>
            {t.label}
            {t.count !== undefined && <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-xs tabular-nums text-fg-muted">{t.count}</span>}
          </Link>
        </span>
      ))}
    </nav>
  );
}
