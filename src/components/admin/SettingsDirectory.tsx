"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, type FormEvent } from "react";
import { ArrowRight, ChevronDown, CloseIcon, SearchIcon } from "@/components/icons";
import type { MenuIconName } from "@/lib/admin-menu";
import { groupSettingsCategories, searchSettings, type SettingsGroupId, type SettingsSectionDef } from "@/lib/settings-areas";
import { MenuGlyph } from "./menu-icons";

export type DirectoryCategory = {
  id: string;
  label: string;
  description: string;
  group?: SettingsGroupId;
  icon?: MenuIconName;
  href: string;
  sections: (SettingsSectionDef & { href: string })[];
};

/**
 * The Settings overview (app/admin/settings/page.tsx):
 * - Instant search over section names, descriptions, keywords and field labels (Enter opens the first match, Escape clears).
 * - Frequently used (pinned) quick-access shortcuts at the top.
 * - Smooth-scrolling group jump pills and collapsible category groups with icons and clear visual hierarchy.
 */
export function SettingsDirectory({ categories, fields, initialQuery = "" }: { categories: DirectoryCategory[]; fields: Record<string, string[]>; initialQuery?: string }) {
  const router = useRouter();
  const [q, setQ] = useState(initialQuery);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const id = useId();
  const all = useMemo(() => categories.flatMap((c) => c.sections), [categories]);
  const found = useMemo(() => (q.trim() ? searchSettings(all, q, fields) : null), [all, q, fields]);
  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const pinned = useMemo(() => all.filter((s) => s.pinned), [all]);
  const grouped = useMemo(() => groupSettingsCategories(categories), [categories]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const first = found?.[0];
    if (first) router.push(first.href);
  };

  const toggleGroup = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="@container space-y-8">
      <form role="search" onSubmit={onSubmit} className="max-w-xl">
        <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-fg">
          Search settings
        </label>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <input
            id={id}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQ("");
            }}
            placeholder="A setting or service: AdSense, SMTP, budget, Turnstile…"
            className="block min-h-11 w-full rounded-xl border border-line-strong bg-surface py-2.5 pl-10 pr-10 text-base text-fg shadow-xs transition-colors placeholder:text-fg-subtle hover:border-slate-400 focus:border-accent focus:outline-none focus:ring-3 focus:ring-accent/20 sm:text-sm"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${id}-hint`}
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ("")}
              aria-label="Clear settings search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-fg-subtle hover:bg-surface-sunken hover:text-fg"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          )}
        </div>
        <p id={`${id}-hint`} className="mt-1.5 text-sm text-fg-subtle">
          Searches section names, keywords and the fields in them. Press Enter to open the top match.
        </p>
      </form>

      {found ? (
        <section aria-live="polite" aria-label="Matching settings" className="space-y-3" data-settings-search-results>
          {found.length === 0 ? (
            <p className="text-sm text-fg-muted">
              No settings match “{q.trim()}”. The{" "}
              <Link href="/admin/user-manual" className="link">
                User manual
              </Link>{" "}
              explains every setting.
            </p>
          ) : (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">
                {found.length} matching section{found.length === 1 ? "" : "s"}
              </p>
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-xs">
                {found.map((s) => {
                  const cat = categoryById.get(s.category);
                  return (
                    <li key={s.id}>
                      <Link
                        href={s.href}
                        className="group flex items-start justify-between gap-4 px-5 py-3.5 transition-colors hover:bg-surface-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">
                            {cat?.icon && <MenuGlyph name={cat.icon} className="h-3.5 w-3.5 shrink-0" />}
                            {cat?.label}
                          </span>
                          <span className="mt-0.5 block font-semibold text-fg group-hover:text-accent-text">{s.label}</span>
                          <span className="mt-0.5 block text-sm text-fg-muted">{s.description}</span>
                        </div>
                        <ArrowRight className="mt-2 h-4 w-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-accent-text" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      ) : (
        <div className="space-y-8">
          {/* Frequently used quick-access strip */}
          {pinned.length > 0 && (
            <section aria-labelledby="settings-pinned-heading" className="space-y-3">
              <h2 id="settings-pinned-heading" className="text-xs font-semibold uppercase tracking-wider text-fg-subtle">
                Frequently used
              </h2>
              <div className="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
                {pinned.map((s) => {
                  const cat = categoryById.get(s.category);
                  return (
                    <Link
                      key={s.id}
                      href={s.href}
                      className="group flex items-start gap-3 rounded-xl border border-line bg-surface p-4 shadow-xs transition-all hover:border-line-strong hover:bg-surface-muted/60 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
                        <MenuGlyph name={cat?.icon ?? "settings"} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-fg group-hover:text-accent-text">{s.label}</span>
                          <span className="shrink-0 text-xs text-fg-subtle">{cat?.label}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs leading-5 text-fg-muted">{s.description}</p>
                      </div>
                    </Link>
                  );
                })}
              </div>
            </section>
          )}

          {/* Smooth-scrolling group jump strip */}
          {grouped.length > 1 && grouped.every((g) => g.label) && (
            <nav aria-label="Settings groups" className="flex flex-wrap gap-2">
              {grouped.map((g) => (
                <a
                  key={g.group}
                  href={`#settings-group-${g.group}`}
                  className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-fg-muted transition-colors hover:border-line-strong hover:bg-surface-muted hover:text-fg"
                >
                  {g.icon && <MenuGlyph name={g.icon} className="h-3.5 w-3.5 shrink-0" />}
                  <span>{g.label}</span>
                </a>
              ))}
            </nav>
          )}

          {/* Collapsible grouped category directory */}
          <div className="space-y-6">
            {grouped.map((g, gi) => {
              const key = g.group || `group-${gi}`;
              const isOpen = !collapsed.has(key);
              const panelId = `settings-dir-group-${key}`;
              return (
                <section key={key} id={g.group ? `settings-group-${g.group}` : undefined} className="space-y-3">
                  {g.label && (
                    <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
                      <button
                        type="button"
                        onClick={() => toggleGroup(key)}
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                        className="group flex min-h-8 items-center gap-2 rounded-lg px-1 py-0.5 text-left text-sm font-semibold text-fg transition-colors hover:text-accent-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        {g.icon && <MenuGlyph name={g.icon} className="h-4 w-4 shrink-0 text-accent-text" />}
                        <span>{g.label}</span>
                        <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-xs font-medium text-fg-subtle">{g.categories.length}</span>
                        <ChevronDown className={`h-4 w-4 text-fg-subtle transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`} />
                      </button>
                    </div>
                  )}
                  <div id={panelId} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                    <div className="overflow-hidden">
                      <ul className="grid gap-4 pb-1 @2xl:grid-cols-2 @5xl:grid-cols-3">
                        {g.categories.map((c) => (
                          <li key={c.id} className="flex min-w-0 flex-col rounded-xl border border-line bg-surface p-5 shadow-xs transition-shadow hover:shadow-sm">
                            <div className="flex items-start gap-3">
                              {c.icon && (
                                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface-muted text-accent-text">
                                  <MenuGlyph name={c.icon} className="h-4 w-4" />
                                </span>
                              )}
                              <div className="min-w-0 flex-1">
                                <h2 className="text-base font-semibold text-fg">
                                  <Link href={c.href} tabIndex={isOpen ? undefined : -1} className="hover:text-accent-text hover:underline">
                                    {c.label}
                                  </Link>
                                </h2>
                                <p className="mt-1 text-sm leading-6 text-fg-muted">{c.description}</p>
                              </div>
                            </div>
                            <ul className="mt-3.5 space-y-1.5 border-t border-line pt-3">
                              {c.sections.map((s) => (
                                <li key={s.id}>
                                  <Link
                                    href={s.href}
                                    tabIndex={isOpen ? undefined : -1}
                                    className="link inline-flex items-center gap-1 text-sm"
                                  >
                                    {s.label}
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
