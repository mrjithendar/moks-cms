"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarViewPicker } from "@/components/editorial/CalendarViewPicker";
import { useAdminMenu } from "@/components/admin/AdminMenuContext";
import { filterPalette, paletteItems, type PaletteItem } from "@/lib/admin-palette";

/**
 * SEO pages are ordinary CMS admin pages (navigation is the main admin sidebar). This keeps the ⌘K / Ctrl+K command
 * palette (sections, settings, articles, keywords) and the Dashboard's Search & traffic view controls (date range +
 * comparison toggle as URL params, Search Console property, sync-status pill). On the Calendar's pages it draws the
 * Calendar view select (D-305: the menu has one Calendar item with no sub-items).
 */
export type SyncPill = { state: "ok" | "stale" | "error" | "disconnected" | "never_synced"; label: string; detail: string };

const PILL: Record<SyncPill["state"], string> = {
  ok: "bg-success-soft text-success-strong ring-emerald-600/20",
  stale: "bg-warning-soft text-warning-strong ring-amber-600/25",
  error: "bg-danger-soft text-danger-strong ring-red-600/20",
  disconnected: "bg-surface-muted text-fg-muted ring-line-strong",
  never_synced: "bg-surface-muted text-fg-muted ring-line-strong",
};

function Palette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [remote, setRemote] = useState<PaletteItem[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  // The menu this person sees and the settings sections (lib/admin-palette.ts): no page list of its own.
  const menu = useAdminMenu();
  const local = useMemo(() => paletteItems(menu.items, { seoAgent: menu.seoAgent }), [menu]);
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => input.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      opener.current?.focus?.();
    };
  }, [open]);
  useEffect(() => {
    if (!open || q.trim().length < 2) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/admin/seo/palette?q=${encodeURIComponent(q.trim())}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : []))
        .then((rows: PaletteItem[]) => setRemote(rows))
        .catch(() => {});
    }, 150);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, open]);
  if (!open) return null;
  const needle = q.trim();
  const items = [...filterPalette(local, needle), ...(needle.length >= 2 ? remote : [])].slice(0, 30);
  const go = (i: PaletteItem | undefined) => {
    if (!i) return;
    onClose();
    router.push(i.href);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Command palette" className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl">
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls="seo-palette-list"
          aria-activedescendant={items[active] ? `seo-pal-${active}` : undefined}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") setActive((a) => Math.min(items.length - 1, a + 1));
            else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
            else if (e.key === "Enter") go(items[active]);
            else return;
            e.preventDefault();
          }}
          placeholder="Jump to a section, setting, article or keyword…"
          className="min-h-12 w-full border-b border-line bg-surface px-4 text-base text-fg outline-none"
        />
        <ul id="seo-palette-list" role="listbox" className="max-h-[50vh] overflow-y-auto p-2">
          {items.map((i, k) => (
            <li key={`${i.group}-${i.href}-${i.label}`} id={`seo-pal-${k}`} role="option" aria-selected={k === active} onMouseEnter={() => setActive(k)} onClick={() => go(i)} className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm ${k === active ? "bg-accent-soft text-accent-text" : "text-fg"}`}>
              <span className="min-w-0 truncate">{i.label}</span>
              <span className="shrink-0 text-xs text-fg-subtle">{i.group}</span>
            </li>
          ))}
          {!items.length && <li className="px-3 py-6 text-center text-sm text-fg-subtle">No matches.</li>}
        </ul>
        <p className="border-t border-line px-4 py-2 text-xs text-fg-subtle">↑ ↓ to move · Enter to open · Esc to close</p>
      </div>
    </div>
  );
}

/** The ⌘K / Ctrl+K "Jump to…" palette on SEO pages. Section navigation is the main admin sidebar. */
export function SeoShell({ children }: { children: ReactNode }) {
  const [palette, setPalette] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="min-w-0">
      <CalendarViewPicker />
      {children}
      <Palette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}

/** Period / compare / property / sync bar above Search & traffic on the admin Dashboard (URL params, shareable). */
export function SeoViewControls({ property, sync }: { property: string | null; sync: SyncPill }) {
  const pathname = usePathname();
  const router = useRouter();
  const sp = useSearchParams();
  const [palette, setPalette] = useState(false);
  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(sp);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k === "range" && v !== "custom") {
      p.delete("start");
      p.delete("end");
    }
    router.push(`${pathname}?${p}`, { scroll: false });
  };
  const range = sp.get("range") ?? "28";
  return (
    <>
      <div role="toolbar" aria-label="Search and traffic view" className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2">
        <label className="flex items-center gap-1.5 text-xs text-fg-subtle">
          <span className="max-sm:sr-only">Period</span>
          <select value={range} onChange={(e) => setParam("range", e.target.value)} className="min-h-11 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg sm:min-h-9">
            <option value="7">Last 7 days</option>
            <option value="28">Last 28 days</option>
            <option value="90">Last 90 days</option>
            {range === "custom" && <option value="custom">Custom</option>}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-1.5 text-sm text-fg sm:min-h-9">
          <input type="checkbox" checked={sp.get("compare") === "1"} onChange={(e) => setParam("compare", e.target.checked ? "1" : null)} className="h-4 w-4" />
          Compare to previous
        </label>
        <span className="hidden items-center gap-1 text-xs text-fg-subtle md:flex" title="Search Console property (Settings)">
          <span aria-hidden="true">◎</span> {property ? <Link href="/admin/settings/integrations?section=search-console" className="max-w-[14rem] truncate hover:underline">{property}</Link> : <Link href="/admin/settings/integrations?section=search-console" className="underline">No property set</Link>}
        </span>
        <Link href="/admin/sync" title={sync.detail} className={`inline-flex min-h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium ring-1 ring-inset ${PILL[sync.state]}`}>
          <span aria-hidden="true">{sync.state === "ok" ? "●" : sync.state === "error" ? "✕" : sync.state === "stale" ? "◐" : "○"}</span>{sync.label}
        </Link>
        <button type="button" onClick={() => setPalette(true)} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm text-fg-muted hover:text-fg sm:min-h-9">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><circle cx="11" cy="11" r="6" /><path d="m20 20-4-4" /></svg>
          <span className="max-sm:sr-only">Jump to…</span>
          <kbd className="hidden rounded border border-line px-1 text-[0.7rem] text-fg-subtle sm:inline">⌘K</kbd>
        </button>
      </div>
      <Palette open={palette} onClose={() => setPalette(false)} />
    </>
  );
}
