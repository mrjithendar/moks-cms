import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";

/**
 * The top of an admin page: its name, one or two sentences on what it is for, and its main actions (beside the name
 * from `lg`, below it on tablets and phones, where the admin menu takes the room; they wrap onto more lines rather
 * than push the page sideways). `breadcrumbs`: the pages above this one (Settings / Users & access), drawn above the
 * name; they wrap, never widen the page.
 */
export function AdminHeader({ title, description, actions, breadcrumbs }: { title: string; description?: ReactNode; actions?: ReactNode; breadcrumbs?: { href: string; label: string }[] }) {
  return (
    <div className="mb-8 flex flex-col gap-4 border-b border-line pb-6 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        {breadcrumbs && breadcrumbs.length > 0 && (
          <nav aria-label="Breadcrumb" className="mb-1.5">
            <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-fg-subtle">
              {breadcrumbs.map((b) => (
                <li key={b.href} className="flex min-w-0 items-center gap-1.5">
                  <Link href={b.href} className="font-medium hover:text-fg hover:underline">
                    {b.label}
                  </Link>
                  <span aria-hidden="true">/</span>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <h1 className="text-2xl font-semibold tracking-tight text-fg [overflow-wrap:anywhere]">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-[0.9375rem] leading-6 text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex min-w-0 flex-wrap gap-2 lg:justify-end">{actions}</div>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-line bg-surface p-5 shadow-sm sm:p-6 ${className}`}>{children}</div>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <Card>
      <p className="text-sm text-fg-subtle">{label}</p>
      <p className="mt-1.5 text-3xl font-semibold tracking-tight text-fg tabular-nums">{value}</p>
      {hint && <p className="mt-2 text-sm text-fg-subtle">{hint}</p>}
    </Card>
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
  quiet: "bg-surface-sunken text-fg-subtle ring-line",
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

/** A state as a small coloured label, in sentence case ("Not configured", "Test failed"). */
export function StatusPill({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[STATUS_TONE[status] ?? "neutral"]}`}>
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

export const th = "whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold text-fg-subtle";
export const td = "px-4 py-3 align-top text-sm text-fg-muted";

/**
 * A table in its own frame: a table wider than the page scrolls sideways inside the frame, never the page. The frame is
 * `relative` so that what is positioned inside it (the `sr-only` label of an actions column) is placed in the frame:
 * without it, such a label is placed at its spot in the wide table relative to the page, and the whole page scrolled
 * sideways (Flows → Schedules on a phone, 2026-11-26).
 */
export function Table({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="relative overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="region" aria-label="Table (scrolls sideways)">
      <table className="min-w-full divide-y divide-line">
        <thead className="bg-surface-muted">{head}</thead>
        <tbody className="divide-y divide-line [&>tr]:transition-colors [&>tr:hover]:bg-surface-muted">{children}</tbody>
      </table>
    </div>
  );
}
