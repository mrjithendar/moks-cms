"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type MouseEvent, type ReactNode } from "react";
import { MenuGlyph } from "@/components/admin/menu-icons";
import { settingsNavClass, settingsNavItemClass, UnsavedChangesBoundary, useMayLeave } from "@/components/admin/SettingsSections";
import { inputClass } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";

export type WorkspacePart = { id: string; label: string };
export type WorkspaceItem = { id: string; label: string; part: string; href: string; icon?: MenuIconName };
/** An entry under the open item: a place on the page (`#…`) or a page of its own. */
export type WorkspaceSub = { id: string; label: string; href: string; current?: boolean };

/**
 * The secondary navigation of an Editorial calendar workspace (Settings, D-166; SEO, D-168): a vertical list beside
 * the content instead of rows of tabs under the calendar's own tabs.
 *
 * - From `lg` up: a sticky, independently scrolling list of `items` under their `parts` headings; the open item lists
 *   `subs` underneath (two or more).
 * - Below `lg` (phones and portrait tablets): one `<select>` of the items, by heading. Nothing scrolls sideways.
 * - `unsaved`: forms inside report unsaved changes (`useUnsavedChanges`, as in the Settings area); leaving then asks
 *   first, and so does closing the tab. `boundaryKey` is what counts as leaving (default: the open item).
 */
export function WorkspaceLayout({
  label,
  parts,
  items,
  current,
  subs = [],
  unsaved = false,
  boundaryKey,
  children,
}: {
  label: string;
  parts: readonly WorkspacePart[];
  items: readonly WorkspaceItem[];
  current: string;
  subs?: readonly WorkspaceSub[];
  unsaved?: boolean;
  boundaryKey?: string;
  children: ReactNode;
}) {
  const body = (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[15.5rem_minmax(0,1fr)]">
      <WorkspaceNav label={label} parts={parts} items={items} current={current} subs={subs} />
      <div className="min-w-0">{children}</div>
    </div>
  );
  return unsaved ? <UnsavedChangesBoundary current={boundaryKey ?? current}>{body}</UnsavedChangesBoundary> : body;
}

function WorkspaceNav({ label, parts, items, current, subs }: { label: string; parts: readonly WorkspacePart[]; items: readonly WorkspaceItem[]; current: string; subs: readonly WorkspaceSub[] }) {
  const router = useRouter();
  // Without an UnsavedChangesBoundary around it, this always lets the person leave.
  const mayLeave = useMayLeave();
  const guard = (open: boolean) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!open && !mayLeave()) e.preventDefault();
  };
  const choose = (id: string) => {
    const item = items.find((x) => x.id === id);
    if (!item || id === current || !mayLeave()) return;
    router.push(item.href);
  };
  const of = (part: string) => items.filter((i) => i.part === part);

  return (
    <nav aria-label={label} className={settingsNavClass}>
      {/* Phones and portrait tablets: one select. */}
      <label className="block rounded-xl border border-line bg-surface p-3 shadow-xs lg:hidden">
        <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">{label}</span>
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
      </label>

      {/* Desktop and landscape tablets: the list. */}
      <div className="hidden rounded-xl border border-line bg-surface p-2 shadow-xs lg:block">
        {parts.map((p, n) => (
          <div key={p.id} className={n > 0 ? "mt-2 border-t border-line pt-2" : undefined}>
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
                          return (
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
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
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
