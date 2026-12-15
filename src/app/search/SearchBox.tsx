"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { AskLauncher } from "@/components/ask/AskLauncher";
import type { AskClientConfig } from "@/components/ask/types";
import { searchEntries, type SearchEntry } from "@/lib/seo/search-index";

export type SearchSuggestions = {
  topics: { label: string; href: string }[];
  tags: string[];
  recent: { title: string; path: string }[];
};

type Props = {
  /** From /search?q=…, so a search can be shared as a link. */
  initialQuery?: string;
  suggestions: SearchSuggestions;
  /** Ask the Blog, offered when nothing matches (null when the assistant is off). */
  ask: { config: AskClientConfig; mode: "inline" | "opener" } | null;
};

const chip =
  "inline-flex min-h-10 items-center rounded-full border border-line bg-surface px-3.5 text-sm text-fg-muted transition-colors hover:border-line-strong hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * Client search over a prebuilt JSON index; the index is fetched once the reader starts typing (or at once when the
 * page was opened with ?q=). The query is kept in the address (replaceState), so the page can be shared or reloaded.
 */
export function SearchBox({ initialQuery = "", suggestions, ask }: Props) {
  const id = useId();
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState<SearchEntry[] | null>(null);
  const [error, setError] = useState(false);
  const loading = useRef(false);

  function load() {
    if (index || loading.current) return;
    loading.current = true;
    fetch("/search-index.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: SearchEntry[]) => setIndex(data))
      .catch(() => setError(true));
  }

  // A shared link (?q=…) searches straight away.
  useEffect(() => {
    if (initialQuery.trim()) load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, for the query the page was opened with

  // Keep ?q= in the address without adding a history entry per keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const url = new URL(window.location.href);
      const q = query.trim();
      if ((url.searchParams.get("q") ?? "") === q) return;
      if (q) url.searchParams.set("q", q);
      else url.searchParams.delete("q");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }, 300);
    return () => window.clearTimeout(t);
  }, [query]);

  const results = index ? searchEntries(index, query) : [];
  const searching = query.trim().length > 0;
  const status = error
    ? "Search is unavailable right now."
    : !searching
      ? ""
      : !index
        ? "Loading…"
        : `${results.length} result${results.length === 1 ? "" : "s"}`;
  const noMatch = searching && index !== null && results.length === 0;

  function pick(term: string) {
    setQuery(term);
    load();
  }

  return (
    <div>
      <form role="search" onSubmit={(e) => e.preventDefault()}>
        <label htmlFor={id} className="block text-sm font-medium text-fg">
          Search articles
        </label>
        <input
          id={id}
          type="search"
          name="q"
          value={query}
          onFocus={load}
          onChange={(e) => {
            setQuery(e.target.value);
            load();
          }}
          placeholder="e.g. argo cd, terraform, mcp"
          autoComplete="off"
          enterKeyHint="search"
          className="mt-2 w-full rounded-xl border border-line-strong bg-surface px-4 py-3.5 text-base text-fg shadow-sm placeholder:text-fg-subtle focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15"
        />
      </form>
      <p role="status" aria-live="polite" className="mt-3 text-sm text-fg-subtle">
        {status}
      </p>

      {!searching && (
        <div className="mt-4 space-y-6">
          {suggestions.tags.length > 0 && (
            <section aria-labelledby={`${id}-try`}>
              <h2 id={`${id}-try`} className="text-sm font-semibold text-fg">
                Try
              </h2>
              <ul className="mt-2 flex flex-wrap gap-2">
                {suggestions.tags.map((t) => (
                  <li key={t}>
                    <button type="button" onClick={() => pick(t)} className={chip}>
                      {t}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {suggestions.topics.length > 0 && (
            <section aria-labelledby={`${id}-topics`}>
              <h2 id={`${id}-topics`} className="text-sm font-semibold text-fg">
                Topics
              </h2>
              <ul className="mt-2 flex flex-wrap gap-2">
                {suggestions.topics.map((t) => (
                  <li key={t.href}>
                    <Link href={t.href} className={chip}>
                      {t.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {suggestions.recent.length > 0 && (
            <section aria-labelledby={`${id}-recent`}>
              <h2 id={`${id}-recent`} className="text-sm font-semibold text-fg">
                Recent posts
              </h2>
              <ul className="mt-2 divide-y divide-line">
                {suggestions.recent.map((r) => (
                  <li key={r.path}>
                    <Link href={r.path} className="block py-2.5 text-[0.9375rem] font-medium text-fg hover:underline">
                      {r.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {noMatch && (
        <div className="mt-4 rounded-xl border border-line bg-surface-muted p-4 sm:p-5">
          <p className="text-[0.9375rem] font-semibold text-fg [overflow-wrap:anywhere]">No article matches “{query.trim()}”.</p>
          <p className="mt-1 text-sm text-fg-muted">Try fewer or different words{ask ? ", or ask the question in your own words." : "."}</p>
          {ask && (
            <div className="mt-4">
              <AskLauncher config={ask.config} mode={ask.mode} embedded />
            </div>
          )}
        </div>
      )}

      <ul className="mt-6 space-y-3">
        {results.map((r) => (
          // The whole card is one link (the title link is stretched over it).
          <li
            key={r.path}
            className="group relative rounded-xl border border-line p-4 transition-colors hover:border-line-strong hover:bg-surface-muted has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-accent sm:p-5"
          >
            <p className="text-xs font-medium text-fg-subtle">
              {r.type} · {r.category}
            </p>
            <Link href={r.path} className="mt-1 block font-semibold text-fg after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none group-hover:underline">
              {r.title}
            </Link>
            <p className="mt-1 text-sm leading-6 text-fg-muted">{r.description}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
