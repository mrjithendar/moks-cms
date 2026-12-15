"use client";

import Link from "@/components/admin/AdminLink";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { LocalTime } from "@/components/LocalTime";
import { MenuGlyph } from "@/components/admin/menu-icons";
import { StatusPill } from "@/components/admin/ui";
import { WorkspacePickerSlot } from "@/components/editorial/WorkspaceNav";
import { CloseIcon, SearchIcon } from "@/components/icons";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass, inputClass } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";
import { integrationGroupAnchor } from "@/lib/integration-catalogue";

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
  /** Where it is configured, the first being the primary one; `inline`: a section of Integrations, opened in its row. */
  configure: { label: string; href: string; inline: boolean }[];
  usedBy: { label: string; href: string }[];
  unavailable: string | null;
};
export type DirectoryGroup = { id: string; label: string; info: string; icon: MenuIconName; cards: DirectoryCard[] };
/** The integration whose configuration is open (`?section=<id>`), drawn under its row: the section's forms, rendered by the server. */
export type OpenConfiguration = { rowId: string; sectionLabel: string; anchor: string; closeHref: string; panel: ReactNode };

const STATES = [
  { id: "all", label: "Every state" },
  { id: "attention", label: "Needs attention" },
  { id: "connected", label: "Connected or set up" },
  { id: "unset", label: "Not set up" },
  { id: "unavailable", label: "Not available" },
] as const;
type StateId = (typeof STATES)[number]["id"];

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/**
 * Admin settings → Integrations (D-154, compact since D-169): every outside service in one list, grouped, one row each
 * with its state, what it is missing and a live test where one exists. Configure opens the integration's form under its
 * row (the address's `?section=`, so a save comes back to it, and only that form is loaded); Details shows when it last
 * worked, its last check, its webhook, what uses it and where its credential lives. Filter by state, group or name;
 * unavailable services are listed so nobody hunts for them, never shown as connected.
 */
export function IntegrationDirectoryView({ groups, open }: { groups: DirectoryGroup[]; open: OpenConfiguration | null }) {
  const [state, setState] = useState<StateId>("all");
  const [group, setGroup] = useState("all");
  const [q, setQ] = useState("");
  const id = useId();
  const all = useMemo(() => groups.flatMap((g) => g.cards), [groups]);
  const counts = useMemo(() => {
    const c: Record<StateId, number> = { all: all.length, attention: 0, connected: 0, unset: 0, unavailable: 0 };
    for (const card of all) c[card.bucket] += 1;
    return c;
  }, [all]);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const filtering = state !== "all" || group !== "all" || words.length > 0;
  // Compact by default (UI polish phase 5): the services that are set up or need attention, with "Show all" for the
  // rest, so the page is not 27 rows long. Everything is shown while filtering, when nothing is set up yet, and when
  // the address points at a group or an integration (the settings list links to each group).
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const check = () => {
      if (!/^#integrations?-/.test(window.location.hash)) return;
      setExpanded(true);
      // The target was in the markup but hidden, so the browser could not scroll to it: do it once it is shown.
      const target = window.location.hash.slice(1);
      requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView());
    };
    check();
    window.addEventListener("hashchange", check);
    return () => window.removeEventListener("hashchange", check);
  }, []);
  const inUse = counts.attention + counts.connected;
  const compact = !expanded && !filtering && inUse > 0 && inUse < all.length;
  // The open row is always listed: a save can move it out of the state being shown.
  const matches = (c: DirectoryCard, g: DirectoryGroup) =>
    c.id === open?.rowId ||
    ((group === "all" || g.id === group) &&
      (state === "all" || c.bucket === state) &&
      words.every((w) => fold(`${c.name} ${c.description} ${g.label}`).includes(w)));
  // Rows the compact view leaves out stay in the markup, hidden, so every #integration-… address still has its target.
  const concealed = (c: DirectoryCard) => compact && c.id !== open?.rowId && c.bucket !== "attention" && c.bucket !== "connected";
  const shown = groups.map((g) => ({ ...g, cards: g.cards.filter((c) => matches(c, g)) })).filter((g) => g.cards.length > 0);

  return (
    <div className="space-y-6">
      <WorkspacePickerSlot>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-xl border border-line bg-surface p-3 shadow-xs sm:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] [[data-workspace-picker-slot]_&]:rounded-none [[data-workspace-picker-slot]_&]:border-0 [[data-workspace-picker-slot]_&]:border-t [[data-workspace-picker-slot]_&]:border-line [[data-workspace-picker-slot]_&]:bg-transparent [[data-workspace-picker-slot]_&]:px-0 [[data-workspace-picker-slot]_&]:pb-0 [[data-workspace-picker-slot]_&]:shadow-none">
        <label className="relative block min-w-0 sm:col-span-2 xl:col-span-1">
          <span className="mb-1 block text-xs font-medium text-fg-muted">Find an integration</span>
          <span className="relative block">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQ("");
              }}
              placeholder="Name or what it does…"
              autoComplete="off"
              className={`${inputClass} pl-9 pr-11 [&::-webkit-search-cancel-button]:hidden`}
            />
            {q && (
              <button type="button" onClick={() => setQ("")} aria-label="Clear the search" className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-fg-muted hover:bg-surface-sunken hover:text-fg">
                <CloseIcon className="h-4 w-4" />
              </button>
            )}
          </span>
        </label>
        <label className="block min-w-0">
          <span className="mb-1 block text-xs font-medium text-fg-muted">State</span>
          <select value={state} onChange={(e) => setState(e.target.value as StateId)} className={inputClass}>
            {STATES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({counts[s.id]})
              </option>
            ))}
          </select>
        </label>
        <label className="block min-w-0">
          <span className="mb-1 block text-xs font-medium text-fg-muted">Group</span>
          <select value={group} onChange={(e) => setGroup(e.target.value)} className={inputClass}>
            <option value="all">Every group</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      </WorkspacePickerSlot>

      <p className="text-sm text-fg-muted" aria-live="polite">
        {filtering
          ? `${shown.reduce((n, g) => n + g.cards.length, 0)} of ${all.length} integrations shown.`
          : `${counts.connected} of ${all.length - counts.unavailable} connected or set up${counts.attention ? `, ${counts.attention} need${counts.attention === 1 ? "s" : ""} attention` : ""}.`}
        {compact && " Only those are listed below."}
        {filtering && (
          <>
            {" "}
            <button
              type="button"
              className="link"
              onClick={() => {
                setState("all");
                setGroup("all");
                setQ("");
              }}
            >
              Show all
            </button>
          </>
        )}
      </p>

      {shown.length === 0 && <p className="text-sm text-fg-muted">No integration matches.</p>}

      {shown.map((g) => (
        <section key={g.id} hidden={g.cards.every(concealed)} id={integrationGroupAnchor(g.id)} aria-labelledby={`${id}-${g.id}`} style={{ scrollMarginTop: "1rem" }} className="space-y-2">
          <div className="min-w-0">
            <h3 id={`${id}-${g.id}`} className="text-sm font-semibold uppercase tracking-wide text-fg-subtle">
              {g.label}
            </h3>
            <p className="mt-0.5 text-sm text-fg-muted">{g.info}</p>
          </div>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-xs">
            {g.cards.map((c) => (
              <li key={c.id} hidden={concealed(c)} className="min-w-0">
                <IntegrationRow card={c} icon={g.icon} open={open?.rowId === c.id ? open : null} />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {compact && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-dashed border-line-strong px-4 py-3">
          <p className="text-sm text-fg-muted">
            {counts.unset} not set up{counts.unavailable ? ` and ${counts.unavailable} not available` : ""} are hidden.
          </p>
          <button type="button" className={buttonClass("secondary", "sm")} onClick={() => setExpanded(true)}>
            Show all {all.length}
          </button>
        </div>
      )}
    </div>
  );
}

/** One integration: name, what it does, its state and its actions on one line (wrapping on a phone). */
function IntegrationRow({ card: c, icon, open }: { card: DirectoryCard; icon: MenuIconName; open: OpenConfiguration | null }) {
  const muted = c.bucket === "unavailable";
  const primary = c.configure[0];
  const others = c.configure.slice(1);
  const verb = c.bucket === "unset" ? "Set up" : "Configure";
  return (
    <article id={`integration-${c.id}`} aria-labelledby={`integration-${c.id}-name`} style={{ scrollMarginTop: "1rem" }} className={open ? "bg-surface-muted/60" : muted ? "bg-surface-muted/40" : undefined}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-3 sm:px-4">
        <span aria-hidden="true" className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line ${muted ? "text-fg-subtle" : "bg-surface-muted text-fg-muted"}`}>
          <MenuGlyph name={icon} className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 id={`integration-${c.id}-name`} className={`font-semibold leading-6 [overflow-wrap:anywhere] ${muted ? "text-fg-muted" : "text-fg"}`}>
              {c.name}
            </h4>
            <StatusPill status={c.status} />
          </div>
          <p className="mt-0.5 text-sm leading-6 text-fg-muted">{c.description}</p>
          {c.unavailable ? (
            <p className="mt-0.5 text-sm leading-6 text-fg-muted">{c.unavailable}</p>
          ) : (
            c.detail && <p className={`mt-0.5 text-sm leading-6 [overflow-wrap:anywhere] ${c.status === "not working" ? "text-danger" : "text-fg"}`}>{c.detail}</p>
          )}
        </div>
        {!muted && (
          <div className="flex w-full flex-wrap items-center gap-2 pl-11 sm:w-auto sm:shrink-0 sm:pl-0">
            {primary &&
              (open ? (
                <Link href={open.closeHref} scroll={false} aria-label={`Close ${c.name}'s configuration`} className={buttonClass("secondary", "sm")}>
                  Close
                </Link>
              ) : (
                <Link
                  href={primary.href}
                  scroll={primary.inline ? false : undefined}
                  aria-label={`${verb} ${c.name}: ${primary.label}`}
                  className={buttonClass(c.bucket === "unset" ? "primary" : "secondary", "sm")}
                >
                  {verb}
                </Link>
              ))}
            {c.testable && <ApiButton url="/api/admin/integrations/test" body={{ id: c.id }} label="Test connection" variant="ghost" />}
          </div>
        )}
      </div>

      {!muted && (
        <details className="group px-3 pb-3 text-xs text-fg-muted sm:px-4 sm:pl-[3.75rem]">
          <summary className="inline-flex min-h-8 cursor-pointer select-none items-center font-medium text-fg-muted hover:text-fg">Details: last check, credentials and access</summary>
          <dl className="mt-1 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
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
            {c.usedBy.length > 0 && (
              <Fact label="Used by">
                <Links links={c.usedBy} />
              </Fact>
            )}
            {others.length > 0 && (
              <Fact label="Also set in">
                <Links links={others} />
              </Fact>
            )}
            <Fact label="Credentials">{c.credentials}</Fact>
            {c.access && <Fact label="Access">{c.access}</Fact>}
            {c.docs && (
              <Fact label="Documentation">
                <a href={c.docs} target="_blank" rel="noopener noreferrer" className="link">
                  {c.name}
                  <span className="sr-only"> (opens in a new tab)</span> ↗
                </a>
              </Fact>
            )}
          </dl>
        </details>
      )}

      {open && (
        <div id={open.anchor} role="region" aria-label={`Configure ${open.sectionLabel}`} style={{ scrollMarginTop: "1rem" }} className="space-y-4 border-t border-line bg-canvas px-3 py-4 sm:px-4">
          {open.panel}
        </div>
      )}
    </article>
  );
}

function Links({ links }: { links: readonly { label: string; href: string }[] }) {
  return (
    <>
      {links.map((u, i) => (
        <span key={u.href}>
          {i > 0 && ", "}
          <Link className="link" href={u.href}>
            {u.label}
          </Link>
        </span>
      ))}
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg-subtle">{label}</dt>
      <dd className="min-w-0 text-fg-muted [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}
