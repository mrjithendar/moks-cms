"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { UnsavedChangesBoundary, UnsavedChangesScope } from "@/components/admin/SettingsSections";
import { ChevronDown, CloseIcon, SearchIcon } from "@/components/icons";
import { buttonClass } from "@/components/ui/form";

/**
 * Editorial → Editorial Settings (D-310): one page of vertically stacked expandable sections with one search box. No
 * tabs and no list of areas: a section opens in place, and shows its forms one after the other, each with its own
 * heading and Save button. The search looks at every section and every form in it: a section with a match opens, the
 * forms that match are outlined, the others in that section are hidden (unless the section's own name matches). Forms
 * stay mounted while a section is closed, so nothing typed is lost; a section says when one of its forms has unsaved
 * changes, and each form can discard its own (Cancel changes). Leaving the page with unsaved changes asks first
 * (UnsavedChangesBoundary).
 */

const SearchContext = createContext("");
const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
const wordsOf = (q: string) => fold(q).split(/\s+/).filter(Boolean);
const hits = (words: string[], ...parts: (string | readonly string[] | undefined)[]) => {
  const hay = fold(parts.flatMap((x) => (x === undefined ? [] : typeof x === "string" ? [x] : [...x])).join(" "));
  return words.every((w) => hay.includes(w));
};

/** What the search knows of one form of a section. */
export type EntryMeta = { key: string; anchor: string; title: string; description: string; summary?: string; keywords: readonly string[]; ownHeading: boolean };

/** The search box and the column of sections. */
export function EditorialSettingsSearch({ children }: { children: ReactNode }) {
  const [q, setQ] = useState("");
  const id = useId();
  return (
    <UnsavedChangesBoundary current="editorial-settings">
      <div role="search" className="relative mb-4 w-full max-w-xl">
        <label htmlFor={id} className="sr-only">
          Search editorial settings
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
          placeholder="Search editorial settings, e.g. slots, approval, alt text…"
          autoComplete="off"
          className="block min-h-10 w-full rounded-lg border border-line bg-surface py-1.5 pl-8 pr-8 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {q && (
          <button type="button" onClick={() => setQ("")} aria-label="Clear the search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-subtle hover:bg-surface-sunken hover:text-fg">
            <CloseIcon className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <SearchContext.Provider value={q}>
        <div className="space-y-3">{children}</div>
      </SearchContext.Provider>
      {q.trim() && <NoMatch query={q} />}
    </UnsavedChangesBoundary>
  );
}

/** "No setting matches" when every section is hidden by the search. */
function NoMatch({ query }: { query: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [none, setNone] = useState(false);
  useEffect(() => {
    const column = ref.current?.previousElementSibling;
    setNone(Boolean(column) && [...(column?.children ?? [])].every((el) => (el as HTMLElement).hidden));
  }, [query]);
  return (
    <p ref={ref} role="status" className={none ? "mt-2 text-sm text-fg-muted" : "sr-only"}>
      {none ? `No editorial setting matches “${query.trim()}”.` : ""}
    </p>
  );
}

/**
 * One section of the page: its header (a button that opens and closes it) and, open, its forms. `entries` and
 * `children` are in the same order: one node per entry. `flashFor`: the entry key a saved form's message belongs to.
 */
export function EditorialSettingsSection({
  anchor,
  title,
  description,
  keywords,
  entries,
  defaultOpen,
  flash,
  flashFor,
  children,
}: {
  anchor: string;
  title: string;
  description: string;
  keywords: readonly string[];
  entries: readonly EntryMeta[];
  defaultOpen: boolean;
  flash?: ReactNode;
  flashFor?: string | null;
  children: ReactNode[];
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [dirty, setDirty] = useState<ReadonlySet<string>>(new Set());
  const q = useContext(SearchContext);
  const bodyId = useId();
  const words = wordsOf(q);
  const searching = words.length > 0;
  const own = searching && hits(words, title, description, keywords);
  const matching = entries.map((e) => searching && hits(words, e.title, e.description, e.summary, e.keywords));
  const visible = !searching || own || matching.some(Boolean);
  const shown = open || (searching && visible);

  const onDirty = useCallback((key: string, d: boolean) => {
    setDirty((prev) => {
      if (prev.has(key) === d) return prev;
      const next = new Set(prev);
      if (d) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  // An address naming this section or one of its forms (#editorial-settings-…, #section-…) opens it.
  useEffect(() => {
    const anchors = [anchor, ...entries.map((e) => e.anchor)];
    const openIfNamed = () => {
      if (anchors.some((a) => window.location.hash === `#${a}`)) setOpen(true);
    };
    openIfNamed();
    window.addEventListener("hashchange", openIfNamed);
    return () => window.removeEventListener("hashchange", openIfNamed);
  }, [anchor, entries]);

  return (
    <section id={anchor} aria-label={title} hidden={!visible} style={{ scrollMarginTop: "1rem" }} className="min-w-0 rounded-xl border border-line bg-surface shadow-xs">
      <button
        type="button"
        aria-expanded={shown}
        aria-controls={bodyId}
        onClick={() => setOpen(!shown)}
        className="flex w-full items-start gap-3 rounded-xl px-4 py-3 text-left hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:px-5"
      >
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-fg [overflow-wrap:anywhere]">{title}</h2>
            {dirty.size > 0 && <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-strong">Unsaved changes</span>}
          </span>
          <span className="mt-0.5 block text-sm leading-6 text-fg-muted [overflow-wrap:anywhere]">{description}</span>
        </span>
        <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-fg-subtle ${shown ? "rotate-180" : ""}`} />
      </button>
      <div id={bodyId} hidden={!shown} className="min-w-0 divide-y divide-line border-t border-line">
        {entries.map((e, i) => (
          <Entry key={e.key} meta={e} hiddenBySearch={searching && !own && !matching[i]} highlighted={searching && Boolean(matching[i])} onDirty={onDirty} flash={flashFor === e.key ? flash : undefined}>
            {children[i]}
          </Entry>
        ))}
      </div>
    </section>
  );
}

/** One form (or read-only view) inside a section, with its heading, what it is set to now and its own Cancel. */
function Entry({
  meta,
  hiddenBySearch,
  highlighted,
  onDirty,
  flash,
  children,
}: {
  meta: EntryMeta;
  hiddenBySearch: boolean;
  highlighted: boolean;
  onDirty: (key: string, dirty: boolean) => void;
  flash?: ReactNode;
  children: ReactNode;
}) {
  const [dirty, setDirty] = useState(false);
  const [generation, setGeneration] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const report = useCallback(
    (d: boolean) => {
      setDirty(d);
      onDirty(meta.key, d);
    },
    [meta.key, onDirty],
  );

  // A form that draws its own heading: hide its title (the entry's heading says it), keep the rest of its header.
  useEffect(() => {
    if (!meta.ownHeading) return;
    const first = body.current?.querySelector<HTMLElement>("h2, h3");
    if (first && first.textContent?.trim() === meta.title.trim()) {
      const block = first.parentElement;
      if (block) block.hidden = true;
    }
  }, [meta.ownHeading, meta.title, generation]);

  // A form that draws its own heading keeps it as the heading: the entry's title is then not a heading element.
  const Title = meta.ownHeading ? "p" : "h3";
  return (
    <div id={meta.anchor} hidden={hiddenBySearch} style={{ scrollMarginTop: "1rem" }} className={`min-w-0 space-y-4 px-4 py-4 sm:px-5 ${highlighted ? "rounded-lg ring-2 ring-inset ring-accent" : ""}`}>
      <div className="min-w-0">
        <Title className="text-sm font-semibold text-fg [overflow-wrap:anywhere]">{meta.title}</Title>
        <p className="mt-0.5 max-w-3xl text-sm leading-6 text-fg-muted [overflow-wrap:anywhere]">{meta.description}</p>
        {meta.summary && <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">Now: {meta.summary}</p>}
      </div>
      {flash}
      <UnsavedChangesScope onDirty={report}>
        <div ref={body} key={generation} className="min-w-0 space-y-4">
          {children}
        </div>
      </UnsavedChangesScope>
      {dirty && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-sm text-warning-strong">
          <span>{meta.title} has changes that are not saved. Save them with its Save button, or cancel them.</span>
          <button
            type="button"
            className={buttonClass("secondary", "sm")}
            onClick={() => {
              if (window.confirm(`Discard the unsaved changes in ${meta.title}?`)) setGeneration((g) => g + 1);
            }}
          >
            Cancel changes
          </button>
        </div>
      )}
    </div>
  );
}
