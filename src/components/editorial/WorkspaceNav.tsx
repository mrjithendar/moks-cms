"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { MenuGlyph } from "@/components/admin/menu-icons";
import { settingsNavClass, settingsNavItemClass, UnsavedChangesBoundary, useMayLeave } from "@/components/admin/SettingsSections";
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
 * The secondary navigation of a workspace: Editorial calendar → Settings (D-166) and → SEO (D-168), and Admin settings
 * (D-169). A vertical list beside the content instead of rows of tabs.
 *
 * - From `lg` up: a sticky, independently scrolling list of `items` under their `parts` headings; the open item lists
 *   `subs` underneath (two or more).
 * - Below `lg` (phones and portrait tablets): one `<select>` of the items, by heading. Nothing scrolls sideways.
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
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[15.5rem_minmax(0,1fr)]">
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
            <option key={i.id} value={i.id}>
              {i.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );

  return (
    <nav aria-label={label} className={settingsNavClass}>
      {/* Phones and portrait tablets: one select (and the search above it). */}
      {search ? (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-3 shadow-xs lg:hidden">
          {searchBox("select")}
          {results ?? (
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">{label}</span>
              {select}
            </label>
          )}
        </div>
      ) : (
        <label className="block rounded-xl border border-line bg-surface p-3 shadow-xs lg:hidden">
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">{label}</span>
          {select}
        </label>
      )}

      {/* Desktop and landscape tablets: the list. */}
      <div className="hidden rounded-xl border border-line bg-surface p-2 shadow-xs lg:block">
        {search && <div className="border-b border-line p-1 pb-2.5">{searchBox("list")}</div>}
        {results ? (
          <div className="p-1 pt-2">{results}</div>
        ) : (
          parts.map((p, n) => (
            <div key={p.id} className={n > 0 ? "mt-2 border-t border-line pt-2" : search ? "pt-1" : undefined}>
              <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{p.label}</p>
              <ul className="space-y-0.5">
                {of(p.id).map((i) => {
                  const open = i.id === current;
                  return (
                    <li key={i.id}>
                      <Link href={i.href} aria-current={open ? "page" : undefined} onClick={guard(open)} className={settingsNavItemClass(open)}>
                        <span className="flex min-w-0 items-center gap-2.5">
                          {i.icon && <MenuGlyph name={i.icon} className="h-4 w-4 shrink-0 opacity-80" />}
                          <span className="min-w-0 leading-5 [overflow-wrap:anywhere]">{i.label}</span>
                        </span>
                      </Link>
                      {open && subs.length > 1 && (
                        <ul aria-label={`${i.label} sections`} className="mb-1.5 ml-5 mt-0.5 space-y-0.5 border-l border-line pl-2">
                          {subs.map((s) => {
                            const cls = `block rounded-md px-2 py-1 text-[0.8125rem] leading-5 transition-colors [overflow-wrap:anywhere] hover:bg-surface-sunken hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${s.current ? "font-medium text-fg" : "text-fg-muted"}`;
                            return [
                              s.heading && (
                                <li key={`h-${s.id}`} role="presentation" className="px-2 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wide text-fg-subtle">
                                  {s.heading}
                                </li>
                              ),
                              <li key={s.id}>
                                {s.href.startsWith("#") ? (
                                  <a href={s.href} aria-current={s.current ? "location" : undefined} className={cls}>
                                    {s.label}
                                  </a>
                                ) : (
                                  <Link href={s.href} aria-current={s.current ? "true" : undefined} onClick={guard(Boolean(s.current))} className={cls}>
                                    {s.label}
                                  </Link>
                                )}
                              </li>,
                            ];
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
        {footer && !results && <div className="mt-2 border-t border-line px-3 pb-1 pt-2.5 text-xs leading-5 text-fg-muted">{footer}</div>}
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
      <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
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
        className="block min-h-9 w-full rounded-lg border border-line bg-surface-muted py-1.5 pl-8 pr-8 text-sm text-fg placeholder:text-fg-subtle transition-colors focus:border-accent focus:bg-surface focus:outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onChange("")} aria-label="Clear the search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-subtle hover:bg-surface-sunken hover:text-fg">
          <CloseIcon className="h-3.5 w-3.5" />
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
