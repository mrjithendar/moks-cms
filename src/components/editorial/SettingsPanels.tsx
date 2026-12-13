"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { UnsavedChangesBoundary, UnsavedChangesScope } from "@/components/admin/SettingsSections";
import { ChevronDown, CloseIcon, SearchIcon } from "@/components/icons";
import { buttonClass } from "@/components/ui/form";

/**
 * Editorial → Settings (D-211): an area of settings as a column of collapsible panels, one per section, with a search
 * box that filters them. Each panel keeps its forms mounted while closed (nothing typed is lost), says when they have
 * unsaved changes, and can discard them (Cancel: the panel's forms start again from what is saved). Leaving the page
 * with unsaved changes asks first (UnsavedChangesBoundary). Each section still saves with its own Save button.
 */

const SearchContext = createContext("");
const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** The column of panels of one area, with its search box (when it has more than one panel). */
export function SettingsPanels({ area, searchable, children }: { area: string; searchable: boolean; children: ReactNode }) {
  const [q, setQ] = useState("");
  const id = useId();
  return (
    <UnsavedChangesBoundary current={area}>
      {searchable && (
        <div role="search" className="relative mb-4 max-w-md">
          <label htmlFor={id} className="sr-only">
            Search these settings
          </label>
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <input
            id={id}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQ("");
            }}
            placeholder="Search these settings…"
            autoComplete="off"
            className="block min-h-10 w-full rounded-lg border border-line bg-surface py-1.5 pl-8 pr-8 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label="Clear the search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-subtle hover:bg-surface-sunken hover:text-fg">
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
      <SearchContext.Provider value={q}>
        <div className="space-y-3">{children}</div>
      </SearchContext.Provider>
      {searchable && q.trim() && <NoMatch query={q} />}
    </UnsavedChangesBoundary>
  );
}

/** "No setting matches" when every panel is hidden by the search (checked in the page, after the panels hide). */
function NoMatch({ query }: { query: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [none, setNone] = useState(false);
  useEffect(() => {
    const column = ref.current?.previousElementSibling;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read what the panels drew for this query
    setNone(Boolean(column) && [...(column?.children ?? [])].every((el) => (el as HTMLElement).hidden));
  }, [query]);
  return (
    <p ref={ref} role="status" className={none ? "mt-2 text-sm text-fg-muted" : "sr-only"}>
      {none ? `No setting here matches “${query.trim()}”.` : ""}
    </p>
  );
}

/**
 * One section as a panel. `summary`: what it is set to now (shown under the title, open or closed); else its
 * description. `ownHeading`: the section draws its own heading (title and description), so the panel's header is not a
 * heading element and the section's own title is hidden while the panel shows it. `flash`: a saved form's message,
 * shown inside the panel. `keywords` and the title and description are what the area's search looks at.
 */
export function SettingsPanel({
  anchor,
  title,
  description,
  summary,
  keywords,
  defaultOpen,
  ownHeading,
  flash,
  children,
}: {
  anchor: string;
  title: string;
  description: string;
  summary?: string;
  keywords: readonly string[];
  defaultOpen: boolean;
  ownHeading: boolean;
  flash?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [dirty, setDirty] = useState(false);
  const [generation, setGeneration] = useState(0);
  const q = useContext(SearchContext);
  const body = useRef<HTMLDivElement>(null);
  const bodyId = useId();
  const words = fold(q).split(/\s+/).filter(Boolean);
  const hay = fold(`${title} ${description} ${summary ?? ""} ${keywords.join(" ")}`);
  const matches = words.every((w) => hay.includes(w));
  const shown = open || (words.length > 0 && matches);
  const onDirty = useCallback((d: boolean) => setDirty(d), []);

  // A section that draws its own heading: hide its title (the panel's header says it), keep the rest of its header.
  useEffect(() => {
    if (!ownHeading) return;
    const first = body.current?.querySelector<HTMLElement>("h2, h3");
    if (first && first.textContent?.trim() === title.trim()) {
      const block = first.parentElement;
      if (block) block.hidden = true;
    }
  }, [ownHeading, title, generation]);

  // An address naming this section (#section-…), as the menu's search and saved forms use, opens it.
  useEffect(() => {
    const open = () => {
      if (window.location.hash === `#${anchor}`) setOpen(true);
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [anchor]);

  const Title = ownHeading ? "span" : "h3";
  return (
    <section id={anchor} aria-label={title} hidden={!matches} style={{ scrollMarginTop: "1rem" }} className="rounded-xl border border-line bg-surface shadow-xs">
      <button
        type="button"
        aria-expanded={shown}
        aria-controls={bodyId}
        onClick={() => setOpen(!shown)}
        className="flex w-full items-start gap-3 rounded-xl px-4 py-3 text-left hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:px-5"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <Title className="text-base font-semibold text-fg [overflow-wrap:anywhere]">{title}</Title>
            {dirty && <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-strong">Unsaved changes</span>}
          </span>
          <span className="mt-0.5 block text-sm leading-6 text-fg-muted [overflow-wrap:anywhere]">{summary ?? description}</span>
        </span>
        <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-fg-subtle ${shown ? "rotate-180" : ""}`} />
      </button>
      <div id={bodyId} ref={body} hidden={!shown} className="space-y-4 border-t border-line px-4 py-4 sm:px-5">
        {summary && <p className="max-w-3xl text-sm leading-6 text-fg-muted">{description}</p>}
        {flash}
        <UnsavedChangesScope onDirty={onDirty}>
          <div key={generation} className="space-y-4">
            {children}
          </div>
        </UnsavedChangesScope>
        {dirty && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-sm text-warning-strong">
            <span>This panel has changes that are not saved. Save them with the section&apos;s Save button, or cancel them.</span>
            <button
              type="button"
              className={buttonClass("secondary", "sm")}
              onClick={() => {
                if (window.confirm(`Discard the unsaved changes in ${title}?`)) setGeneration((g) => g + 1);
              }}
            >
              Cancel changes
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
