"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type MouseEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { ArrowUp, ChevronDown, CloseIcon, SearchIcon } from "@/components/icons";
import { settingsNavClass, settingsNavItemClass, UnsavedChangesBoundary, useMayLeave } from "@/components/admin/SettingsSections";
import { inputClass } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";
import { groupSettingsCategories, settingsHref, settingsSection, SETTINGS_PATH, type SettingsGroupId } from "@/lib/settings-areas";
import { MenuGlyph } from "./menu-icons";

export type HubSection = { id: string; label: string; description?: string; href: string; /** Heading it is listed under (Editorial calendar, D-149). */ subgroup?: string };

/** The sections with a heading entry before the first section of each subgroup (sections without one get none). */
function withHeadings(sections: HubSection[]): ({ kind: "heading"; label: string } | { kind: "section"; section: HubSection })[] {
  const out: ({ kind: "heading"; label: string } | { kind: "section"; section: HubSection })[] = [];
  let last: string | undefined;
  for (const section of sections) {
    if (section.subgroup && section.subgroup !== last) out.push({ kind: "heading", label: section.subgroup });
    last = section.subgroup;
    out.push({ kind: "section", section });
  }
  return out;
}
export type HubCategory = {
  id: string;
  label: string;
  group?: SettingsGroupId;
  icon?: MenuIconName;
  href: string;
  sections: HubSection[];
};

const STORE_KEY = "admin-settings-hub-groups-v1";
const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

function readCollapsed(): string[] | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

function writeCollapsed(set: Set<string>) {
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify([...set]));
  } catch {
    /* private browsing or storage blocked */
  }
}

/**
 * The Settings area's navigation (app/admin/settings/[category]/page.tsx): two levels, categories grouped into
 * collapsible logical sections (lib/settings-areas.ts) and the open category's sections under it.
 *
 * - From `lg` up (desktop and landscape tablets): a sticky, independently scrollable sidebar with quick-filter
 *   search and collapsible category groups; the open category shows its sections underneath.
 * - Below `lg` (phones and portrait tablets): a category `<select>` (with `<optgroup>`s when grouped) and the
 *   open category's sections as wrapping pills.
 * - Sticky section header bar inside the content area showing category breadcrumb, active section name,
 *   description, and a smooth "Top" button when scrolled down.
 *
 * While a form in the open section has unsaved changes (`useUnsavedChanges`), leaving it asks first. An old
 * `#tab-<id>` link (AI & SEO settings were tabs once) is sent on to that section.
 */
export function SettingsHub({ categories, category, section, children }: { categories: HubCategory[]; category: string; section: string; children: ReactNode }) {
  return (
    <UnsavedChangesBoundary current={section}>
      <HubLayout categories={categories} category={category} section={section}>
        {children}
      </HubLayout>
    </UnsavedChangesBoundary>
  );
}

function HubLayout({ categories, category, section, children }: { categories: HubCategory[]; category: string; section: string; children: ReactNode }) {
  const router = useRouter();
  const mayLeave = useMayLeave();
  const open = categories.find((c) => c.id === category);
  const openSection = open?.sections.find((s) => s.id === section);
  const activeGroup = open?.group ?? "";

  const grouped = useMemo(() => groupSettingsCategories(categories), [categories]);
  const [filter, setFilter] = useState("");
  const [scrolledDown, setScrolledDown] = useState(false);

  // Groups start expanded on SSR and first paint (no hydration mismatch); saved choices load after mount while
  // always keeping the active category's group open.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const saved = readCollapsed();
    if (!saved) return;
    const next = new Set(saved);
    if (activeGroup) next.delete(activeGroup);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only preference read once after hydration
    setCollapsed(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [lastActiveGroup, setLastActiveGroup] = useState(activeGroup);
  if (activeGroup !== lastActiveGroup) {
    setLastActiveGroup(activeGroup);
    if (activeGroup && collapsed.has(activeGroup)) {
      const next = new Set(collapsed);
      next.delete(activeGroup);
      setCollapsed(next);
    }
  }

  const toggleGroup = (g: string) => {
    const next = new Set(collapsed);
    if (next.has(g)) next.delete(g);
    else next.add(g);
    setCollapsed(next);
    writeCollapsed(next);
  };

  useEffect(() => {
    const onScroll = () => setScrolledDown(window.scrollY > 320);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const old = /^#tab-([a-z0-9-]+)$/.exec(window.location.hash)?.[1];
    if (old && old !== section && settingsSection(old)) router.replace(settingsHref(old));
  }, [section, router]);

  /** A link elsewhere asks first when the open section has unsaved changes; the open section's own link never does. */
  const guard = (target: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (target !== section && !mayLeave()) e.preventDefault();
  };
  /** One section as a pill (phones and portrait tablets). */
  const pill = (s: HubSection) => (
    <li key={s.id} className="min-w-0 max-w-full">
      <Link
        href={s.href}
        aria-current={s.id === section ? "page" : undefined}
        onClick={guard(s.id)}
        className={`inline-flex min-h-9 max-w-full items-center rounded-full border px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
          s.id === section ? "border-transparent bg-accent-soft font-semibold text-accent-text" : "border-line-strong bg-surface text-fg-muted hover:bg-surface-sunken hover:text-fg"
        }`}
      >
        {s.label}
      </Link>
    </li>
  );
  const chooseCategory = (id: string) => {
    const c = categories.find((x) => x.id === id);
    if (!c || id === category || !mayLeave()) return;
    router.push(c.href);
  };

  const scrollToTop = () => {
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  };

  const filterWords = useMemo(() => fold(filter).split(/\s+/).filter(Boolean), [filter]);
  const isFiltering = filterWords.length > 0;
  const visibleGroups = useMemo(() => {
    if (!isFiltering) return grouped;
    return grouped
      .map((g) => ({
        ...g,
        categories: g.categories
          .map((c) => {
            const catHit = filterWords.every((w) => fold(`${g.label} ${c.label}`).includes(w));
            const matchingSections = c.sections.filter((s) => filterWords.every((w) => fold(`${g.label} ${c.label} ${s.label} ${s.description ?? ""}`).includes(w)));
            if (catHit) return c;
            if (matchingSections.length > 0) return { ...c, sections: matchingSections };
            return null;
          })
          .filter((c): c is HubCategory => c !== null),
      }))
      .filter((g) => g.categories.length > 0);
  }, [grouped, isFiltering, filterWords]);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[16rem_minmax(0,1fr)] lg:items-start lg:gap-8">
      <nav aria-label="Settings" className={settingsNavClass}>
        {/* Narrow screen: category selector + wrapping section pills */}
        <div className="space-y-3 rounded-xl border border-line bg-surface p-3 shadow-xs lg:hidden">
          <label className="block max-w-md">
            <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">Category</span>
            <select value={category} onChange={(e) => chooseCategory(e.target.value)} className={inputClass}>
              {grouped.map((g) => {
                const options = g.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ));
                return g.label ? (
                  <optgroup key={g.group} label={g.label}>
                    {options}
                  </optgroup>
                ) : (
                  options
                );
              })}
            </select>
          </label>
          {open && open.sections.length > 1 && (
            <ul aria-label={`${open.label} sections`} className="flex flex-wrap gap-2">
              {withHeadings(open.sections).map((e) =>
                e.kind === "heading" ? (
                  <li key={`h-${e.label}`} role="presentation" className="basis-full pt-1 text-xs font-semibold uppercase tracking-wide text-fg-subtle">
                    {e.label}
                  </li>
                ) : (
                  pill(e.section)
                ),
              )}
            </ul>
          )}

        </div>

        {/* Desktop & landscape tablet: collapsible grouped sidebar */}
        <div className="hidden rounded-xl border border-line bg-surface p-3 shadow-xs lg:block">
          <Link href={SETTINGS_PATH} onClick={guard("")} className={`${settingsNavItemClass(false)} mb-2`}>
            <span className="min-w-0">All settings</span>
            <span aria-hidden="true" className="text-fg-subtle">
              ↖
            </span>
          </Link>

          {categories.length >= 6 && (
            <div className="relative mb-2 border-t border-line pt-2.5">
              <SearchIcon className="pointer-events-none absolute left-2.5 top-[1.05rem] h-4 w-4 text-fg-subtle" />
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setFilter("");
                  if (e.key === "Enter") {
                    const firstCat = visibleGroups[0]?.categories[0];
                    const firstTarget = firstCat?.sections[0]?.href ?? firstCat?.href;
                    if (firstTarget && mayLeave()) {
                      e.preventDefault();
                      router.push(firstTarget);
                    }
                  }
                }}
                placeholder="Filter settings…"
                aria-label="Filter settings navigation"
                autoComplete="off"
                className="block min-h-9 w-full rounded-lg border border-line bg-surface-muted py-1.5 pl-8 pr-7 text-sm text-fg placeholder:text-fg-subtle transition-colors focus:border-accent focus:bg-surface focus:outline-none"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter("")}
                  aria-label="Clear settings filter"
                  className="absolute right-2 top-[0.95rem] rounded p-0.5 text-fg-subtle hover:bg-surface-sunken hover:text-fg"
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {visibleGroups.length === 0 ? (
            <p className="border-t border-line px-2 py-3 text-sm text-fg-subtle">No settings match “{filter.trim()}”.</p>
          ) : (
            <div className="divide-y divide-line border-t border-line pt-2">
              {visibleGroups.map((g, gi) => {
                const groupKey = g.group || `g-${gi}`;
                const groupId = g.label ? `hub-nav-group-${groupKey}` : undefined;
                const groupOpen = !g.label || isFiltering || !collapsed.has(groupKey);
                const groupHasActive = g.categories.some((c) => c.id === category);

                return (
                  <div key={groupKey} className={gi > 0 ? "pt-2.5" : undefined} data-settings-group={g.group || undefined}>
                    {g.label && (
                      <button
                        type="button"
                        onClick={() => toggleGroup(groupKey)}
                        aria-expanded={groupOpen}
                        aria-controls={groupId}
                        className="mb-1 flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-xs font-semibold uppercase tracking-wide text-fg-subtle transition-colors hover:bg-surface-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {g.icon && <MenuGlyph name={g.icon} className="h-3.5 w-3.5 shrink-0 opacity-80" />}
                          <span className="truncate">{g.label}</span>
                          {!groupOpen && groupHasActive && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
                        </span>
                        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${groupOpen ? "rotate-180" : ""}`} />
                      </button>
                    )}

                    <div
                      id={groupId}
                      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${groupOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
                    >
                      <div className="overflow-hidden">
                        <ul className="space-y-0.5 pb-2">
                          {g.categories.map((c) => {
                            const isOpen = c.id === category;
                            const single = c.sections.length === 1;
                            const showChildren = (isOpen || isFiltering) && c.sections.length > (isFiltering ? 0 : 1);
                            return (
                              <li key={c.id}>
                                <Link
                                  href={c.href}
                                  aria-current={isOpen ? (single ? "page" : "true") : undefined}
                                  tabIndex={groupOpen ? undefined : -1}
                                  onClick={guard(isOpen ? section : `category:${c.id}`)}
                                  className={settingsNavItemClass(isOpen && single)}
                                >
                                  <span className={`min-w-0 ${isOpen && !single ? "font-semibold text-fg" : ""}`}>{c.label}</span>
                                </Link>
                                {showChildren && (
                                  <ul aria-label={`${c.label} sections`} className="mb-1.5 ml-3 mt-0.5 space-y-0.5 border-l border-line pl-2">
                                    {withHeadings(c.sections).map((e) =>
                                      e.kind === "heading" ? (
                                        <li key={`h-${e.label}`} role="presentation" className="px-2 pb-0.5 pt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                                          {e.label}
                                        </li>
                                      ) : (
                                        <li key={e.section.id}>
                                          <Link
                                            href={e.section.href}
                                            aria-current={e.section.id === section ? "page" : undefined}
                                            tabIndex={groupOpen ? undefined : -1}
                                            onClick={guard(e.section.id)}
                                            className={settingsNavItemClass(e.section.id === section)}
                                          >
                                            <span className="min-w-0">{e.section.label}</span>
                                          </Link>
                                        </li>
                                      ),
                                    )}
                                  </ul>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </nav>

      <div className="min-w-0 space-y-6">
        {open && openSection && (
          <div
            data-settings-sticky-header
            className={`sticky top-chrome z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface/95 px-4 py-3 backdrop-blur-md transition-shadow ${scrolledDown ? "shadow-sm" : "shadow-xs"}`}
          >
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{open.label}</p>
              <p className="truncate text-sm font-semibold text-fg sm:text-base">{openSection.label}</p>
              {openSection.description && <p className="mt-0.5 text-xs text-fg-muted sm:text-sm">{openSection.description}</p>}
            </div>
            {scrolledDown && (
              <button
                type="button"
                onClick={scrollToTop}
                className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg"
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>Top</span>
              </button>
            )}
          </div>
        )}

        <div key={`${category}:${section}`} className="min-w-0 space-y-6 motion-safe:animate-[settings-panel-in_180ms_ease-out]">
          {children}
        </div>
      </div>
    </div>
  );
}
