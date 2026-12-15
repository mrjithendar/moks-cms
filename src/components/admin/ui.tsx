import Link from "@/components/admin/AdminLink";
import type { HTMLAttributes, ReactNode } from "react";

/**
 * The pages above this one, as every admin page draws them (D-332: one style; some pages drew their own before):
 * small links, each followed by a slash, that wrap rather than widen the page.
 */
export function Breadcrumbs({ items, className = "mb-1.5" }: { items: { href: string; label: string }[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-fg-muted">
        {items.map((b) => (
          <li key={b.href} className="flex min-w-0 items-center gap-1.5">
            <Link href={b.href} className="inline-flex min-h-8 items-center font-medium hover:text-fg hover:underline">
              {b.label}
            </Link>
            <span aria-hidden="true" className="text-fg-subtle">/</span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/**
 * The top of an admin page: its name, one sentence on what it is for, and its main actions (beside the name from `lg`,
 * below it on tablets and phones, where the admin menu takes the room; they wrap onto more lines rather than push the
 * page sideways). `breadcrumbs`: the pages above this one (Settings / Users & access), drawn above the name.
 * `about` (D-332): what a reader needs only once, such as how the page works, the settings behind it, limits in effect
 * or a migration it needs, folded under a "How this works" line so the description stays one sentence.
 */
export function AdminHeader({ title, description, actions, breadcrumbs, about }: { title: string; description?: ReactNode; actions?: ReactNode; breadcrumbs?: { href: string; label: string }[]; about?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 border-b border-line pb-4 sm:mb-8 sm:gap-4 sm:pb-6 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        {breadcrumbs && <Breadcrumbs items={breadcrumbs} />}
        <h1 className="text-2xl font-semibold tracking-tight text-fg [overflow-wrap:anywhere]">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-[0.9375rem] leading-6 text-fg-muted">{description}</p>}
        {about && (
          <details className="group mt-2 max-w-3xl text-sm text-fg-muted">
            <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 font-medium text-accent-text hover:underline">
              How this works <span aria-hidden="true" className="transition-transform group-open:rotate-180">⌄</span>
            </summary>
            <div className="mt-1.5 space-y-2 leading-6">{about}</div>
          </details>
        )}
      </div>
      {actions && <div className="flex min-w-0 flex-wrap gap-2 lg:justify-end">{actions}</div>}
    </div>
  );
}

export function Card({ children, className = "", ...rest }: { children: ReactNode; className?: string } & Omit<HTMLAttributes<HTMLDivElement>, "className" | "children">) {
  return <div {...rest} className={`rounded-xl border border-line bg-surface p-5 shadow-sm sm:p-6 ${className}`}>{children}</div>;
}

/**
 * One figure in a card. Compact on phones (UI plan phase 1, D-331): any grid of them shows two side by side there
 * (`data-stat`, globals.css), so a row of four takes two short rows instead of a whole screen.
 */
export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div data-stat className="min-w-0 rounded-xl border border-line bg-surface p-3.5 shadow-sm sm:p-5">
      <p className="text-sm text-fg-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight text-fg tabular-nums sm:mt-1.5 sm:text-3xl">{value}</p>
      {hint && <p className="mt-1.5 text-sm text-fg-muted sm:mt-2">{hint}</p>}
    </div>
  );
}

/**
 * One fixed meaning per tone (UI polish phase 4): success = working or done, info = set up or in progress, warning =
 * needs a look, danger = broken or failed, neutral = off or not set up, quiet = not applicable. Every pill carries its
 * text, so meaning never depends on colour alone. Colours come from the status tokens (theme-tokens.css).
 */
export const PILL_TONES = {
  success: "bg-success-soft text-success ring-success-line",
  info: "bg-info-soft text-info ring-info-line",
  warning: "bg-warning-soft text-warning ring-warning-line",
  danger: "bg-danger-soft text-danger ring-danger-line",
  accent: "bg-accent-soft text-accent-text ring-accent/20",
  neutral: "bg-surface-sunken text-fg-muted ring-line-strong",
  quiet: "bg-surface-sunken text-fg-muted ring-line",
} as const;
export type PillTone = keyof typeof PILL_TONES;

/** Each state's tone. States not listed are neutral. */
export const STATUS_TONE: Record<string, PillTone> = {
  ...Object.fromEntries(["published", "approved", "paid", "open", "ok", "connected", "tested", "completed", "verified"].map((k) => [k, "success"])),
  ...Object.fromEntries(["sent", "scheduled", "configured", "running", "notice"].map((k) => [k, "info"])),
  ...Object.fromEntries(["review", "pending", "hidden", "locked", "degraded", "needs attention", "warning"].map((k) => [k, "warning"])),
  ...Object.fromEntries(["overdue", "failed", "spam", "removed", "reported", "down", "trash", "not working", "test failed", "verification failed", "critical"].map((k) => [k, "danger"])),
  ...Object.fromEntries(["new"].map((k) => [k, "accent"])),
  ...Object.fromEntries(["draft", "rejected", "void", "deleted", "closed", "read", "not configured", "off", "no live check", "info", "cancelled", "not verified"].map((k) => [k, "neutral"])),
  ...Object.fromEntries(["archived", "not available"].map((k) => [k, "quiet"])),
  "using defaults": "neutral",
};

/**
 * A state as a small coloured label, in sentence case ("Not configured", "Test failed"). `status` picks the colour;
 * `label` says the words when they differ from it (a banned user is drawn like spam but reads "Banned", D-331).
 */
export function StatusPill({ status, label }: { status: string; label?: string }) {
  const words = label ?? status;
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[STATUS_TONE[status] ?? "neutral"]}`}>
      {words.charAt(0).toUpperCase() + words.slice(1)}
    </span>
  );
}

export const th = "whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold text-fg-muted";
export const td = "px-4 py-3 align-top text-sm text-fg-muted";

/**
 * A table in its own frame: a table wider than the page scrolls sideways inside the frame, never the page. On phones
 * each row is drawn as a card instead, every value under its column's name (`data-stack`, globals.css and
 * TableLabels, UI plan phase 1, D-331); `stack={false}` keeps the sideways scroll (a grid of numbers read across). The frame is
 * `relative` so that what is positioned inside it (the `sr-only` label of an actions column) is placed in the frame:
 * without it, such a label is placed at its spot in the wide table relative to the page, and the whole page scrolled
 * sideways (Flows → Schedules on a phone, 2026-11-26). `stack="grid"` (D-335) puts a phone card's figures three to a
 * line under the row's name, for a table of numbers.
 */
export function Table({ head, children, stack = true }: { head: ReactNode; children: ReactNode; stack?: boolean | "grid" }) {
  return (
    <div className="relative overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="region" aria-label="Table (scrolls sideways)">
      <table data-stack={stack === "grid" ? "grid" : stack ? "" : undefined} className="min-w-full divide-y divide-line">
        <thead className="bg-surface-muted">{head}</thead>
        <tbody className="divide-y divide-line [&>tr]:transition-colors [&>tr:hover]:bg-surface-muted">{children}</tbody>
      </table>
    </div>
  );
}
