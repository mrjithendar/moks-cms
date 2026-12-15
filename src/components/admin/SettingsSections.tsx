"use client";

import { useSearchParams } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp } from "@/components/icons";
import { inputClass } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";

/**
 * The sectioned layout of the Appearance editor and the other sectioned settings forms: one select of the sections (by
 * group) above the panel at every width (D-305: no secondary sidebars), and a sticky section header with smooth
 * scroll-to-top. Every section is kept in the browser (one shared draft); `useSettingsSection` keeps the open section
 * and `?section=<id>` in step.
 *
 * The Settings area (components/admin/SettingsHub.tsx), where each section is its own server render, shares the
 * unsaved-changes guard exported below.
 */
export type SettingsSection = {
  id: string;
  label: string;
  /** Optional short summary shown in the sticky section header. */
  description?: string;
  /** Problems to fix in this section, shown as a count. */
  problems?: number;
  /** The heading the section is listed under (an optgroup in the select). */
  group?: string;
  /** Not drawn since D-305 (no side list); kept so callers need not change. */
  groupIcon?: MenuIconName;
  /** Not used since D-305 (the quick filter went with the side list); kept so callers need not change. */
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

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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
  stickyHeader = true,
  hasStickyToolbar = false,
  children,
}: {
  sections: readonly SettingsSection[];
  current: string;
  /** Called with the chosen section. */
  onSelect: (id: string) => void;
  label?: string;
  /** Ignored since D-305 (the sections are one select); kept so callers need not change. */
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
  stickyHeader,
  hasStickyToolbar,
  children,
}: {
  sections: readonly SettingsSection[];
  current: string;
  onSelect: (id: string) => void;
  label: string;
  stickyHeader: boolean;
  hasStickyToolbar: boolean;
  children: ReactNode;
}) {
  const mayLeave = useMayLeave();
  const contentRef = useRef<HTMLDivElement>(null);
  const prevSectionRef = useRef(current);

  const runs = useMemo(() => groupSections(sections), [sections]);
  const activeSection = useMemo(() => sections.find((s) => s.id === current), [sections, current]);
  const [scrolledDown, setScrolledDown] = useState(false);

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

  const count = (n: number | undefined) =>
    n ? (
      <span className="shrink-0 rounded-full bg-danger-muted px-1.5 py-0.5 text-xs font-semibold text-danger-strong">
        {n}
        <span className="sr-only"> problems</span>
      </span>
    ) : null;

  // Under a sticky toolbar from sm (Appearance passes stickyHeader={false} since D-335, its one bar naming the section);
  // on a phone under the admin Menu bar.
  const headerTop = hasStickyToolbar ? "top-[calc(var(--spacing-chrome)+var(--admin-menu-bar,0px))] sm:top-[calc(var(--spacing-chrome)+4rem)]" : "top-[calc(var(--spacing-chrome)+var(--admin-menu-bar,0px))]";

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <nav aria-label={label} className="min-w-0">
        <div className="rounded-xl border border-line bg-surface p-3 shadow-xs">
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
