"use client";

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { LocalTime } from "@/components/LocalTime";
import { StatusPill } from "@/components/admin/ui";
import { CloseIcon, SearchIcon } from "@/components/icons";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";

/** One integration as the directory draws it (built on the server by app/admin/settings/sections/integration-directory.tsx). */
export type DirectoryCard = {
  id: string;
  name: string;
  description: string;
  /** The pill's text: a HEALTH_LABEL value, or "not available". */
  status: string;
  /** Which filter it falls under. */
  bucket: "attention" | "connected" | "unset" | "unavailable";
  detail: string;
  lastSuccessAt: string | null;
  lastTest: { ok: boolean; detail: string; at: string } | null;
  testable: boolean;
  facts: { label: string; value: string }[];
  credentials: string;
  access: string | null;
  webhook: { url: string; secretSet: boolean } | null;
  docs: string | null;
  configure: { label: string; href: string }[];
  usedBy: { label: string; href: string }[];
  unavailable: string | null;
};
export type DirectoryGroup = { id: string; label: string; info: string; cards: DirectoryCard[] };

const FILTERS = [
  { id: "all", label: "All" },
  { id: "attention", label: "Needs attention" },
  { id: "connected", label: "Connected or set up" },
  { id: "unset", label: "Not set up" },
  { id: "unavailable", label: "Not available" },
] as const;
type FilterId = (typeof FILTERS)[number]["id"];

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/**
 * Settings → Integrations → All integrations: every outside service, grouped as in the Settings sidebar, each with its
 * state, what it is missing, when it last worked, its last check and a live test where one exists, and where its
 * credential lives. Filter by state or by name; unavailable services are listed so nobody hunts for them, never shown
 * as connected.
 */
export function IntegrationDirectoryView({ groups }: { groups: DirectoryGroup[] }) {
  const [filter, setFilter] = useState<FilterId>("all");
  const [q, setQ] = useState("");
  const id = useId();
  const all = useMemo(() => groups.flatMap((g) => g.cards), [groups]);
  const counts = useMemo(() => {
    const c: Record<FilterId, number> = { all: all.length, attention: 0, connected: 0, unset: 0, unavailable: 0 };
    for (const card of all) c[card.bucket] += 1;
    return c;
  }, [all]);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const shown = groups
    .map((g) => ({
      ...g,
      cards: g.cards.filter((c) => (filter === "all" || c.bucket === filter) && words.every((w) => fold(`${c.name} ${c.description} ${g.label}`).includes(w))),
    }))
    .filter((g) => g.cards.length > 0);

  return (
    <section aria-labelledby={`${id}-h`} className="space-y-6">
      <div className="space-y-1">
        <h2 id={`${id}-h`} className="text-lg font-semibold text-fg">
          All integrations
        </h2>
        <p className="text-sm text-fg-muted">
          Every outside service the site can use, and the one place their credentials are entered. Editorial calendar, AI &amp; SEO and the other settings use these connections and keep no credentials
          of their own. States come from the checks the site already runs; Test runs a live check where one costs nothing.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div role="group" aria-label="Show integrations" className="flex min-w-0 flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                filter === f.id ? "border-transparent bg-accent-soft font-semibold text-accent-text" : "border-line-strong bg-surface text-fg-muted hover:bg-surface-sunken hover:text-fg"
              }`}
            >
              {f.label}
              <span className="tabular-nums text-xs opacity-80">{counts[f.id]}</span>
            </button>
          ))}
        </div>
        <label className="relative block w-full min-w-0 sm:ml-auto sm:w-64">
          <span className="sr-only">Filter integrations by name</span>
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQ("");
            }}
            placeholder="Filter by name…"
            autoComplete="off"
            className="block min-h-9 w-full rounded-lg border border-line bg-surface py-1.5 pl-8 pr-8 text-sm text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
          />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label="Clear the filter" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-subtle hover:bg-surface-sunken hover:text-fg">
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
      </div>

      {shown.length === 0 && <p className="text-sm text-fg-muted">No integration matches.</p>}

      {shown.map((g) => (
        <section key={g.id} aria-labelledby={`${id}-${g.id}`} className="space-y-3">
          <div>
            <h3 id={`${id}-${g.id}`} className="text-sm font-semibold uppercase tracking-wide text-fg-subtle">
              {g.label}
            </h3>
            <p className="mt-0.5 text-sm text-fg-muted">{g.info}</p>
          </div>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 xl:grid-cols-2">
            {g.cards.map((c) => (
              <li key={c.id} className="min-w-0">
                <IntegrationCard card={c} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

/** One integration: also drawn at the top of its own settings section (IntegrationHeader). */
export function IntegrationCard({ card: c, compact = false }: { card: DirectoryCard; compact?: boolean }) {
  const muted = c.bucket === "unavailable";
  return (
    <article id={`integration-${c.id}`} className={`flex h-full min-w-0 flex-col gap-3 rounded-xl border p-4 shadow-xs ${muted ? "border-dashed border-line bg-surface-muted" : "border-line bg-surface"}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h4 className={`font-semibold ${muted ? "text-fg-muted" : "text-fg"}`}>{c.name}</h4>
          {!compact && <p className="mt-0.5 text-sm text-fg-muted">{c.description}</p>}
        </div>
        <StatusPill status={c.status} />
      </header>

      {c.unavailable ? (
        <p className="text-sm text-fg-muted">{c.unavailable}</p>
      ) : (
        <>
          <p className={`text-sm [overflow-wrap:anywhere] ${c.status === "not working" ? "text-red-700 dark:text-red-300" : "text-fg"}`}>{c.detail}</p>
          <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {c.facts.map((f) => (
              <Fact key={f.label} label={f.label}>
                {f.value}
              </Fact>
            ))}
            <Fact label="Last worked">
              <LocalTime iso={c.lastSuccessAt} fallback="not known" />
            </Fact>
            <Fact label="Last check">
              {c.lastTest ? (
                <>
                  <LocalTime iso={c.lastTest.at} />: {c.lastTest.ok ? "passed" : "failed"} ({c.lastTest.detail})
                </>
              ) : c.testable ? (
                "not tested yet"
              ) : (
                "no live test"
              )}
            </Fact>
            {c.webhook && (
              <Fact label="Webhook">
                <code className="[overflow-wrap:anywhere]">{c.webhook.url}</code> · secret {c.webhook.secretSet ? "set" : "not set"}
              </Fact>
            )}
            {!compact && c.usedBy.length > 0 && (
              <Fact label="Used by">
                {c.usedBy.map((u, i) => (
                  <span key={u.href}>
                    {i > 0 && ", "}
                    <Link className="link" href={u.href}>
                      {u.label}
                    </Link>
                  </span>
                ))}
              </Fact>
            )}
          </dl>
          <details className="text-xs text-fg-muted">
            <summary className="cursor-pointer select-none font-medium text-fg-muted hover:text-fg">Credentials and access</summary>
            <dl className="mt-2 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
              <Fact label="Credentials">{c.credentials}</Fact>
              {c.access && <Fact label="Access">{c.access}</Fact>}
            </dl>
          </details>
        </>
      )}

      {(c.configure.length > 0 || c.testable || c.docs) && (
        <footer className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          {!compact &&
            c.configure.map((l, i) => (
              <Link
                key={l.href}
                href={l.href}
                aria-label={i === 0 ? `${c.bucket === "unset" ? "Set up" : "Configure"} ${c.name}: ${l.label}` : undefined}
                className={buttonClass(i === 0 ? (c.bucket === "unset" ? "primary" : "secondary") : "ghost", "sm")}
              >
                {i === 0 ? (c.bucket === "unset" ? "Set up" : "Configure") : l.label}
              </Link>
            ))}
          {c.testable && <ApiButton url="/api/admin/integrations/test" body={{ id: c.id }} label="Test connection" />}
          {c.docs && (
            <a href={c.docs} target="_blank" rel="noopener noreferrer" className="link text-sm">
              Documentation<span className="sr-only"> for {c.name} (opens in a new tab)</span> ↗
            </a>
          )}
        </footer>
      )}
    </article>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-fg-subtle">{label}</dt>
      <dd className="min-w-0 text-fg-muted [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}
