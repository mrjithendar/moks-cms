import Link from "next/link";
import type { ReactNode } from "react";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";

export type NextDate = { id: string; title: string; date: string; time: string | null };

/**
 * This week (D-212): the week's cadence, the next dated items and where the dates live (the connected calendar).
 * Replaces the "Calendar" section's line; the counts are the calendar page's own.
 */
export function ThisWeek({ scheduledThisWeek, readyToSchedule, readyHref, pastDue, pastDueHref, next, connection }: { scheduledThisWeek: number; readyToSchedule: number; readyHref: string; pastDue: number; pastDueHref: string; next: NextDate[]; connection: ReactNode }) {
  return (
    <section aria-labelledby="week-h" className="mb-4 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
      <h2 id="week-h" className="text-base font-semibold text-fg">
        This week
      </h2>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-fg-muted">
        <span>
          <strong className="font-semibold text-fg tabular-nums">{scheduledThisWeek}</strong> scheduled this week
        </span>
        <span aria-hidden>·</span>
        <Link className="hover:underline" href={readyHref}>
          <strong className="font-semibold text-fg tabular-nums">{readyToSchedule}</strong> draft{readyToSchedule === 1 ? "" : "s"} ready to schedule
        </Link>
        {pastDue > 0 && (
          <>
            <span aria-hidden>·</span>
            <Link className="font-medium text-warning-strong hover:underline" href={pastDueHref}>
              {pastDue} overdue
            </Link>
          </>
        )}
      </div>
      <h3 className="mt-3 text-sm font-semibold text-fg">Next dates</h3>
      {next.length === 0 ? (
        <p className="mt-1 text-sm text-fg-muted">No item has a date from today on.</p>
      ) : (
        <ol className="mt-1 divide-y divide-line text-sm">
          {next.map((n) => (
            <li key={n.id} className="flex flex-wrap items-baseline gap-x-3 py-1.5">
              <span className="w-32 shrink-0 tabular-nums text-fg-muted">
                {n.date}
                {n.time ? ` ${n.time}` : ""}
              </span>
              <a className="min-w-0 flex-1 text-fg hover:underline [overflow-wrap:anywhere]" href={`/admin/calendar?phase=all#item-${n.id}`}>
                {n.title}
              </a>
            </li>
          ))}
        </ol>
      )}
      <p className="mt-3 text-xs text-fg-muted">{connection}</p>
    </section>
  );
}

/** Quick actions (D-212): the same flow buttons as Topics, and a jump to the Add an item form. */
export function QuickActions() {
  return (
    <section aria-label="Quick actions" className="mb-6 flex flex-wrap items-start gap-2">
      <ApiButton url="/api/admin/editorial/discovery/run" label="Run discovery" followHref />
      <ApiButton url="/api/admin/editorial/validation/run" label="Run validation" confirm="Have the Editorial Strategist validate the new topics now?" followHref />
      <ApiButton url="/api/admin/editorial/selection/run" label="Run scheduling" confirm="Rank the valid topics and give the best (as many as Topic ranking → At most per run allows) calendar dates now?" followHref />
      <a className={buttonClass("primary", "sm")} href="#add-item-h">
        Add an item
      </a>
    </section>
  );
}
