"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { UnsavedChangesBoundary, useMayLeave } from "@/components/admin/SettingsSections";
import { CloseIcon, SearchIcon } from "@/components/icons";
import { inputClass } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";
import { searchSettings, type SettingsSectionDef } from "@/lib/settings-areas";

export type WorkspacePart = { id: string; label: string };
export type WorkspaceItem = { id: string; label: string; part: string; href: string; icon?: MenuIconName };
/** An entry under the open item: a place on the page (`#…`) or a page of its own; `heading` is drawn above it (AI & SEO's subgroups). */
export type WorkspaceSub = { id: string; label: string; href: string; current?: boolean; heading?: string };
/** A section the navigation's search can find: the registry's entry, where it is, and the name of its group. */
export type SearchEntry = SettingsSectionDef & { href: string; groupLabel: string };
export type WorkspaceSearch = { entries: readonly SearchEntry[]; fields?: Record<string, string[]>; initialQuery?: string };

/**
 * How a workspace's pages are chosen: the SEO pages (D-168) and Admin settings (D-169). Since D-305 (the admin redesign:
 * no secondary sidebars, no tabs) it is one `<select>` of the `items`, by `parts` heading, above the content at every
 * width, and a second `<select>` of the open item's `subs` when it has two or more (by heading; "Go to a section…" until the
 * address names one). Nothing scrolls sideways.
 * - `unsaved`: forms inside report unsaved changes (`useUnsavedChanges`, as in the Settings area); leaving then asks
 *   first, and so does closing the tab. `boundaryKey` is what counts as leaving (default: the open item).
 * - `search` (Admin settings): a box above the list (and above the select) that finds a section by its name, its
 *   group, what it does, its keywords and the names of its fields; the matches replace the list while there is text.
 *   Enter opens the first, Escape clears. `footer`: a line under the list.
 */
export function WorkspaceLayout({
  label,
  parts,
  items,
  current,
  subs = [],
  unsaved = false,
  boundaryKey,
  search,
  footer,
  children,
}: {
  label: string;
  parts: readonly WorkspacePart[];
  items: readonly WorkspaceItem[];
  current: string;
  subs?: readonly WorkspaceSub[];
  unsaved?: boolean;
  boundaryKey?: string;
  search?: WorkspaceSearch;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const body = (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <WorkspaceNav label={label} parts={parts} items={items} current={current} subs={subs} search={search} footer={footer} />
      <div className="min-w-0">{children}</div>
    </div>
  );
  return unsaved ? <UnsavedChangesBoundary current={boundaryKey ?? current}>{body}</UnsavedChangesBoundary> : body;
}

function WorkspaceNav({
  label,
  parts,
  items,
  current,
  subs,
  search,
  footer,
}: {
  label: string;
  parts: readonly WorkspacePart[];
  items: readonly WorkspaceItem[];
  current: string;
  subs: readonly WorkspaceSub[];
  search?: WorkspaceSearch;
  footer?: ReactNode;
}) {
  const router = useRouter();
  // Without an UnsavedChangesBoundary around it, this always lets the person leave.
  const mayLeave = useMayLeave();
  const [q, setQ] = useState(search?.initialQuery ?? "");
  const found = useMemo(() => (search && q.trim() ? searchSettings(search.entries, q, search.fields) : null), [search, q]);
  const guard = (open: boolean) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!open && !mayLeave()) e.preventDefault();
  };
  const choose = (id: string) => {
    const item = items.find((x) => x.id === id);
    if (!item || id === current || !mayLeave()) return;
    router.push(item.href);
  };
  const of = (part: string) => items.filter((i) => i.part === part);
  const searchBox = (where: "list" | "select") =>
    search && (
      <SearchBox
        where={where}
        label={label}
        value={q}
        onChange={setQ}
        onEnter={() => {
          const first = found?.[0];
          if (first && mayLeave()) router.push(first.href);
        }}
      />
    );
  const results = found && <SearchResults found={found} query={q} onPick={guard(false)} />;
  const select = (
    <select value={current} onChange={(e) => choose(e.target.value)} className={inputClass}>
      {parts.map((p) => (
        <optgroup key={p.id} label={p.label}>
          {of(p.id).map((i) => (
            <option key={i.id} value={i.id} data-href={i.href}>
              {i.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );

  // The open section, if the address names one; else a "Go to a section…" prompt is shown in the select.
  const sub = subs.find((x) => x.current);
  // A place on this page that was just picked stays shown in the select (the address' own section is the server's).
  const [pickedId, setPicked] = useState<string | null>(null);
  const picked = pickedId && subs.some((x) => x.id === pickedId) ? pickedId : null;
  // Runs under the same heading (a heading starts a run; the entries after it stay under it), drawn as optgroups.
  const subRuns = useMemo(() => {
    const runs: { heading: string; items: WorkspaceSub[] }[] = [];
    for (const x of subs) {
      const last = runs.at(-1);
      if (last && !x.heading) last.items.push(x);
      else runs.push({ heading: x.heading ?? "", items: [x] });
    }
    return runs;
  }, [subs]);
  const goToSub = (id: string) => {
    const target = subs.find((x) => x.id === id);
    if (!target) return;
    if (target.href.startsWith("#")) {
      setPicked(target.id);
      window.location.hash = target.href;
      return;
    }
    if (!mayLeave()) return;
    router.push(target.href);
  };
  const subOption = (x: WorkspaceSub) => (
    <option key={x.id} value={x.id} data-href={x.href}>
      {x.label}
    </option>
  );

  return (
    <nav aria-label={label} className="min-w-0">
      <div data-workspace-picker className="space-y-3 rounded-xl border border-line bg-surface p-3 shadow-xs sm:flex sm:flex-wrap sm:items-end sm:gap-3 sm:space-y-0">
        {search && <div className="sm:min-w-56 sm:flex-1">{searchBox("select")}</div>}
        {results ? (
          <div className="w-full">{results}</div>
        ) : (
          <>
            <label className="block sm:min-w-56 sm:flex-1">
              <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">{label}</span>
              {select}
            </label>
            {subs.length > 1 && (
              <label className="block sm:min-w-56 sm:flex-1">
                <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">Section</span>
                <select value={picked ?? sub?.id ?? ""} onChange={(e) => goToSub(e.target.value)} className={inputClass}>
                  {!sub && !picked && (
                    <option value="" disabled>
                      Go to a section…
                    </option>
                  )}
                  {subRuns.map((run, i) =>
                    run.heading ? (
                      <optgroup key={`${run.heading}-${i}`} label={run.heading}>
                        {run.items.map(subOption)}
                      </optgroup>
                    ) : (
                      run.items.map(subOption)
                    ),
                  )}
                </select>
              </label>
            )}
          </>
        )}
        {/* A page's own filters join the picker here (Integrations' Find, State and Group, D-337), so a page has one
            box of controls, not two: the page portals them into this slot (WorkspacePickerSlot). */}
        <div data-workspace-picker-slot hidden={Boolean(results)} className="w-full empty:hidden" />
        {footer && !results && <div className="w-full text-xs leading-5 text-fg-muted">{footer}</div>}
      </div>
    </nav>
  );
}

function SearchBox({ where, label, value, onChange, onEnter }: { where: "list" | "select"; label: string; value: string; onChange: (v: string) => void; onEnter: () => void }) {
  const id = useId();
  return (
    <div role="search" className="relative">
      <label htmlFor={`${id}-${where}`} className="sr-only">
        Search {label.toLowerCase()}
      </label>
      <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
      <input
        id={`${id}-${where}`}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onChange("");
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter();
          }
        }}
        placeholder="Search settings…"
        autoComplete="off"
        className="block min-h-11 w-full rounded-lg border border-line bg-surface-muted py-2 pl-9 pr-11 text-base text-fg placeholder:text-fg-subtle transition-colors focus:border-accent focus:bg-surface focus:outline-none sm:text-sm [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear the search" className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-fg-muted hover:bg-surface-sunken hover:text-fg">
          <CloseIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

function SearchResults({ found, query, onPick }: { found: readonly SearchEntry[]; query: string; onPick: (e: MouseEvent<HTMLAnchorElement>) => void }) {
  if (found.length === 0) return <p className="px-2 py-2 text-sm text-fg-muted">No setting matches “{query.trim()}”.</p>;
  return (
    <div>
      <p className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle" aria-live="polite">
        {found.length} {found.length === 1 ? "match" : "matches"}
      </p>
      <ul className="space-y-0.5">
        {found.map((s) => (
          <li key={s.id}>
            <Link href={s.href} onClick={onPick} className="block rounded-lg px-2.5 py-1.5 transition-colors hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <span className="block text-sm font-medium leading-5 text-fg [overflow-wrap:anywhere]">{s.label}</span>
              <span className="block text-xs leading-5 text-fg-subtle [overflow-wrap:anywhere]">{s.groupLabel}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Brings the section an address names (`?section=<id>`, which every settings link and form redirect uses) into view
 * once the page is drawn. A `#field` in the address wins (UnsavedChangesBoundary puts the cursor there).
 */
export function ScrollToSection({ anchor }: { anchor: string | null }) {
  useEffect(() => {
    if (!anchor || window.location.hash) return;
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(anchor)?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
  }, [anchor]);
  return null;
}

const noSubscribe = () => () => {};
const pickerSlot = () => document.querySelector("[data-workspace-picker-slot]");
const noSlot = () => null;

/**
 * Draws `children` inside the workspace's picker box (its `data-workspace-picker-slot`) when the page has one, so a
 * page's own filters sit in the same box as the settings search and selects (UI plan phase 5, D-337); elsewhere, and
 * before the page is hydrated, they are drawn where they stand.
 */
export function WorkspacePickerSlot({ children }: { children: ReactNode }) {
  // Read from the page after hydration (null on the server and in the first client render, so both match).
  const slot = useSyncExternalStore(noSubscribe, pickerSlot, noSlot);
  return slot ? createPortal(children, slot) : <>{children}</>;
}
