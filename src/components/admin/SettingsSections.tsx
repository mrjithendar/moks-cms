"use client";

import { useSearchParams } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronDown, CloseIcon, SearchIcon } from "@/components/icons";
import { inputClass } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";
import { MenuGlyph } from "./menu-icons";

/**
 * The sectioned layout of the Appearance editor: collapsible grouped sections on the left from `lg` up (desktop
 * and landscape tablets), a select above the panel on smaller screens, quick-filter search when there are many
 * sections, and a sticky section header with smooth scroll-to-top. Every section is kept in the browser (one shared
 * draft); `useSettingsSection` keeps the open section and `?section=<id>` in step.
 *
 * The Settings area (components/admin/SettingsHub.tsx), where each section is its own server render, shares the
 * unsaved-changes guard and navigation styling helpers exported below.
 */
export type SettingsSection = {
  id: string;
  label: string;
  /** Optional short summary shown in the sticky section header. */
  description?: string;
  /** Problems to fix in this section, shown as a count. */
  problems?: number;
  /** A collapsible heading the section is listed under (an optgroup in the narrow-screen select). */
  group?: string;
  /** Optional icon rendered on the group header. */
  groupIcon?: MenuIconName;
  /** Extra keywords matched by the section quick-filter. */
  keywords?: readonly string[];
};

/** The sections in runs of the same group, in their order: `[{ group: "SEO", sections: [...] }, ...]`; no group = "". */
export function groupSections<T extends { group?: string }>(sections: readonly T[]): { group: string; sections: T[] }[] {
  const runs: { group: string; sections: T[] }[] = [];
  for (const s of sections) {
    const g = s.group ?? "";
    const last = runs.at(-1);
    if (last && last.group === g) last.sections.push(s);
    else runs.push({ group: g, sections: [s] });
  }
  return runs;
}

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readCollapsed(storageKey: string): string[] | null {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

function writeCollapsed(storageKey: string, collapsed: Set<string>) {
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify([...collapsed]));
  } catch {
    /* private browsing or storage blocked */
  }
}

type Unsaved = { report: (id: symbol, dirty: boolean) => void; dirty: () => boolean };
const UnsavedContext = createContext<Unsaved | null>(null);

export const LEAVE_QUESTION = "This section has changes that are not saved. Leave it without saving?";

/** Tell the surrounding settings page that this form has unsaved changes (or no longer has). Safe outside one. */
export function useUnsavedChanges(dirty: boolean): void {
  const ctx = useContext(UnsavedContext);
  const id = useRef(Symbol("form"));
  useEffect(() => {
    const key = id.current;
    ctx?.report(key, dirty);
    return () => ctx?.report(key, false);
  }, [ctx, dirty]);
}

/** Whether the person may leave the open section now: true without unsaved changes, else their answer to LEAVE_QUESTION. */
export function useMayLeave(): () => boolean {
  const ctx = useContext(UnsavedContext);
  return useCallback(() => !ctx || !ctx.dirty() || window.confirm(LEAVE_QUESTION), [ctx]);
}

/**
 * The unsaved-changes guard of a settings page (this layout and the Settings area, components/admin/SettingsHub):
 * forms inside report with `useUnsavedChanges`; closing the tab with unsaved changes asks first; and a link to one field
 * (…?section=ml#field-id) smoothly scrolls to it and puts the cursor in it whenever `current` changes.
 */
export function UnsavedChangesBoundary({ current, children }: { current: string; children: ReactNode }) {
  const dirtyForms = useRef(new Set<symbol>());
  const [dirty, setDirty] = useState(false);
  const unsaved = useMemo<Unsaved>(
    () => ({
      report: (id, isDirty) => {
        if (isDirty) dirtyForms.current.add(id);
        else dirtyForms.current.delete(id);
        setDirty(dirtyForms.current.size > 0);
      },
      dirty: () => dirtyForms.current.size > 0,
    }),
    [],
  );

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || el instanceof HTMLButtonElement) el.focus({ preventScroll: true });
  }, [current]);

  return <UnsavedContext.Provider value={unsaved}>{children}</UnsavedContext.Provider>;
}

/**
 * A part of a settings page that wants to know whether its own forms have unsaved changes (Editorial → Settings
 * panels, D-211): its forms still report to the page's UnsavedChangesBoundary (leaving the page asks first), and
 * `onDirty` hears about this part alone.
 */
export function UnsavedChangesScope({ onDirty, children }: { onDirty: (dirty: boolean) => void; children: ReactNode }) {
  const parent = useContext(UnsavedContext);
  const dirtyForms = useRef(new Set<symbol>());
  const notify = useRef(onDirty);
  useEffect(() => {
    notify.current = onDirty;
  }, [onDirty]);
  const scope = useMemo<Unsaved>(
    () => ({
      report: (id, isDirty) => {
        if (isDirty) dirtyForms.current.add(id);
        else dirtyForms.current.delete(id);
        parent?.report(id, isDirty);
        notify.current(dirtyForms.current.size > 0);
      },
      dirty: () => parent?.dirty() ?? dirtyForms.current.size > 0,
    }),
    [parent],
  );
  return <UnsavedContext.Provider value={scope}>{children}</UnsavedContext.Provider>;
}

/**
 * The open section as browser state, in step with `?section=` both ways: a menu link to another section of the same
 * page changes the address without loading the page again, so the section follows the address when it changes; and
 * choosing a section writes it to the address for bookmarks.
 */
export function useSettingsSection<Id extends string>(sections: readonly { id: Id }[], initial: string | undefined, fallback: Id): [Id, (id: Id) => void] {
  const known = useCallback((id: string | null | undefined): id is Id => sections.some((s) => s.id === id), [sections]);
  const [section, setSection] = useState<Id>(known(initial) ? initial : fallback);
  const inAddress = useSearchParams().get("section");
  const [lastInAddress, setLastInAddress] = useState(inAddress);
  if (inAddress !== lastInAddress) {
    setLastInAddress(inAddress);
    if (inAddress !== section && known(inAddress)) setSection(inAddress);
  }
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("section", section);
    window.history.replaceState(null, "", url);
  }, [section]);
  return [section, setSection];
}

export function SettingsSections({
  sections,
  current,
  onSelect,
  label = "Settings sections",
  searchable,
  stickyHeader = true,
  hasStickyToolbar = false,
  children,
}: {
  sections: readonly SettingsSection[];
  current: string;
  /** Called with the chosen section. */
  onSelect: (id: string) => void;
  label?: string;
  /** Show a quick-filter input above the section list. Defaults to true when there are 6+ sections. */
  searchable?: boolean;
  /** Render a compact sticky section header above the active panel. */
  stickyHeader?: boolean;
  /** Offset sticky nav and header below an existing sticky toolbar (e.g. Appearance draft/publish bar). */
  hasStickyToolbar?: boolean;
  children: ReactNode;
}) {
  return (
    <UnsavedChangesBoundary current={current}>
      <SectionList
        sections={sections}
        current={current}
        onSelect={onSelect}
        label={label}
        searchable={searchable}
        stickyHeader={stickyHeader}
        hasStickyToolbar={hasStickyToolbar}
      >
        {children}
      </SectionList>
    </UnsavedChangesBoundary>
  );
}

function SectionList({
  sections,
  current,
  onSelect,
  label,
  searchable,
  stickyHeader,
  hasStickyToolbar,
  children,
}: {
  sections: readonly SettingsSection[];
  current: string;
  onSelect: (id: string) => void;
  label: string;
  searchable?: boolean;
  stickyHeader: boolean;
  hasStickyToolbar: boolean;
  children: ReactNode;
}) {
  const mayLeave = useMayLeave();
  const contentRef = useRef<HTMLDivElement>(null);
  const prevSectionRef = useRef(current);

  const runs = useMemo(() => groupSections(sections), [sections]);
  const activeSection = useMemo(() => sections.find((s) => s.id === current), [sections, current]);
  const activeGroup = activeSection?.group ?? "";
  const showSearch = searchable ?? sections.length >= 6;
  const [filter, setFilter] = useState("");
  const [scrolledDown, setScrolledDown] = useState(false);
  const storageKey = `admin-settings-sections:${label}`;

  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const saved = readCollapsed(storageKey);
    if (!saved) return;
    const next = new Set(saved);
    if (activeGroup) next.delete(activeGroup);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only preference read once after hydration
    setCollapsed(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const [lastActiveGroup, setLastActiveGroup] = useState(activeGroup);
  if (activeGroup !== lastActiveGroup) {
    setLastActiveGroup(activeGroup);
    if (activeGroup && collapsed.has(activeGroup)) {
      const next = new Set(collapsed);
      next.delete(activeGroup);
      setCollapsed(next);
    }
  }

  const toggleGroup = (group: string) => {
    const next = new Set(collapsed);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    setCollapsed(next);
    writeCollapsed(storageKey, next);
  };

  useEffect(() => {
    if (!stickyHeader) return;
    const onScroll = () => setScrolledDown(window.scrollY > 320);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [stickyHeader]);

  // Smoothly return to the top of the settings content when switching sections on a long page.
  useEffect(() => {
    if (prevSectionRef.current === current) return;
    prevSectionRef.current = current;
    if (window.location.hash) return;
    const el = contentRef.current;
    if (!el || typeof el.getBoundingClientRect !== "function") return;
    const rect = el.getBoundingClientRect();
    if (rect.top < 0) {
      const offset = hasStickyToolbar ? 168 : 112;
      const top = Math.max(0, window.scrollY + rect.top - offset);
      window.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
  }, [current, hasStickyToolbar]);

  const go = (id: string) => {
    if (id === current || !mayLeave()) return;
    onSelect(id);
  };

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };

  const filterWords = useMemo(() => fold(filter).split(/\s+/).filter(Boolean), [filter]);
  const visibleRuns = useMemo(() => {
    if (filterWords.length === 0) return runs;
    return runs
      .map(({ group, sections: run }) => ({
        group,
        sections: run.filter((s) => {
          const hay = fold(`${s.label} ${s.description ?? ""} ${group} ${(s.keywords ?? []).join(" ")}`);
          return filterWords.every((w) => hay.includes(w));
        }),
      }))
      .filter((r) => r.sections.length > 0);
  }, [runs, filterWords]);

  const count = (n: number | undefined) =>
    n ? (
      <span className="shrink-0 rounded-full bg-danger-muted px-1.5 py-0.5 text-xs font-semibold text-danger-strong">
        {n}
        <span className="sr-only"> problems</span>
      </span>
    ) : null;

  const navTop = hasStickyToolbar ? "lg:top-[calc(var(--spacing-chrome)+6rem)]" : "lg:top-[calc(var(--spacing-chrome)+1.5rem)]";
  const headerTop = hasStickyToolbar ? "top-[calc(var(--spacing-chrome)+4.75rem)]" : "top-chrome";

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-8">
      <nav
        aria-label={label}
        className={`min-w-0 lg:sticky ${navTop} lg:max-h-[calc(100dvh-var(--spacing-chrome)-3rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain lg:scroll-smooth`}
      >
        <div className="rounded-xl border border-line bg-surface p-3 shadow-xs lg:hidden">
          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">Section</span>
            <select value={current} onChange={(e) => go(e.target.value)} className={inputClass}>
              {runs.map(({ group, sections: run }) => {
                const options = run.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                    {s.problems ? ` (${s.problems} to fix)` : ""}
                  </option>
                ));
                return group ? (
                  <optgroup key={group} label={group}>
                    {options}
                  </optgroup>
                ) : (
                  options
                );
              })}
            </select>
          </label>
        </div>

        <div className="hidden rounded-xl border border-line bg-surface p-3 shadow-xs lg:block">
          {showSearch && (
            <div className="relative mb-3 border-b border-line pb-3">
              <SearchIcon className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setFilter("");
                  if (e.key === "Enter") {
                    const first = visibleRuns[0]?.sections[0];
                    if (first) {
                      e.preventDefault();
                      go(first.id);
                    }
                  }
                }}
                placeholder="Filter sections…"
                aria-label="Filter settings sections"
                autoComplete="off"
                className="block min-h-9 w-full rounded-lg border border-line bg-surface-muted py-1.5 pl-8 pr-7 text-sm text-fg placeholder:text-fg-subtle transition-colors focus:border-accent focus:bg-surface focus:outline-none"
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter("")}
                  aria-label="Clear section filter"
                  className="absolute right-2 top-2 rounded p-0.5 text-fg-subtle hover:bg-surface-sunken hover:text-fg"
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {visibleRuns.length === 0 ? (
            <p className="px-2 py-3 text-sm text-fg-subtle">No sections match “{filter.trim()}”.</p>
          ) : (
            <div className="divide-y divide-line">
              {visibleRuns.map(({ group, sections: run }, i) => {
                const groupId = group ? `settings-section-group-${group.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : undefined;
                const isFiltering = filterWords.length > 0;
                const isOpen = !group || isFiltering || !collapsed.has(group);
                const groupHasActive = run.some((s) => s.id === current);
                const groupProblems = run.reduce((acc, s) => acc + (s.problems ?? 0), 0);
                const groupIcon = run.find((s) => s.groupIcon)?.groupIcon;

                return (
                  <div key={group || i} className={i > 0 ? "pt-2.5" : undefined} data-settings-group={group || undefined}>
                    {group && (
                      <button
                        type="button"
                        onClick={() => toggleGroup(group)}
                        aria-expanded={isOpen}
                        aria-controls={groupId}
                        className="mb-1 flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-xs font-semibold uppercase tracking-wide text-fg-subtle transition-colors hover:bg-surface-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          {groupIcon && <MenuGlyph name={groupIcon} className="h-3.5 w-3.5 shrink-0 opacity-80" />}
                          <span className="truncate">{group}</span>
                          {!isOpen && groupHasActive && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {!isOpen && count(groupProblems)}
                          <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`} />
                        </span>
                      </button>
                    )}

                    <div
                      id={groupId}
                      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${isOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
                    >
                      <div className="overflow-hidden">
                        <ul aria-label={group || undefined} className="space-y-0.5 pb-2">
                          {run.map((s) => (
                            <li key={s.id}>
                              <button
                                type="button"
                                onClick={() => go(s.id)}
                                aria-current={s.id === current ? "page" : undefined}
                                tabIndex={isOpen ? undefined : -1}
                                className={settingsNavItemClass(s.id === current)}
                              >
                                <span className="min-w-0">{s.label}</span>
                                {count(s.problems)}
                              </button>
                            </li>
                          ))}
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

      <div ref={contentRef} className="min-w-0 space-y-6">
        {stickyHeader && activeSection && (
          <div
            data-settings-sticky-header
            className={`sticky ${headerTop} z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface/95 px-4 py-3 backdrop-blur-md transition-shadow ${scrolledDown ? "shadow-sm" : "shadow-xs"}`}
          >
            <div className="min-w-0">
              {activeSection.group && <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{activeSection.group}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate text-sm font-semibold text-fg sm:text-base">{activeSection.label}</p>
                {count(activeSection.problems)}
              </div>
              {activeSection.description && <p className="mt-0.5 text-xs text-fg-muted sm:text-sm">{activeSection.description}</p>}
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

        <div key={current} className="min-w-0 space-y-6 motion-safe:animate-[settings-panel-in_180ms_ease-out]">
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * The list of sections beside a settings form from `lg` up: it stays in view below the site header while the form
 * scrolls, and scrolls smoothly on its own only when taller than the viewport. Below `lg` it renders a compact picker.
 */
export const settingsNavClass =
  "min-w-0 lg:sticky lg:top-[calc(var(--spacing-chrome)+1.5rem)] lg:max-h-[calc(100dvh-var(--spacing-chrome)-3rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain lg:scroll-smooth";

/** One entry of a settings list: active item carries a subtle left accent bar and tinted surface. */
export const settingsNavItemClass = (active: boolean) =>
  `relative flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
    active
      ? "bg-accent-soft font-semibold text-accent-text before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-accent"
      : "font-medium text-fg-muted hover:bg-surface-sunken/80 hover:text-fg"
  }`;
