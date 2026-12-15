import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import type { CalendarPanel as PanelId } from "@/lib/editorial/calendar-address-keys";

/**
 * One expandable panel of the Editorial Calendar page (Phase 03, D-342): the planner, the review queue, Discovery
 * activity, the performance summary and Promotion are panels of the one page, not menu sub-items, tabs or sub-pages.
 * The heading is a link that opens or closes the panel through the address (`panels`), so the state survives a reload
 * and a shared link, and a closed panel loads none of its data. The summary line stays visible while it is closed.
 */
export function CalendarPanel({ id, title, summary, open, toggleHref, children }: { id: PanelId; title: string; summary?: ReactNode; open: boolean; toggleHref: string; children?: ReactNode }) {
  return (
    <section id={`panel-${id}`} aria-labelledby={`panel-${id}-h`} data-panel={id} data-open={open ? "true" : "false"} className="mb-6 min-w-0 scroll-mt-24 rounded-xl border border-line bg-surface shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <h2 id={`panel-${id}-h`} className="text-base font-semibold text-fg">
          <Link prefetch={false} scroll={false} href={toggleHref} aria-expanded={open} aria-controls={open ? `panel-${id}-body` : undefined} className="inline-flex items-center gap-2 hover:underline">
            <span aria-hidden="true" className={`inline-block text-fg-muted transition-transform ${open ? "rotate-90" : ""}`}>
              ›
            </span>
            {title}
          </Link>
        </h2>
        {summary && <p className="min-w-0 text-sm text-fg-muted [overflow-wrap:anywhere]">{summary}</p>}
      </div>
      {open && (
        <div id={`panel-${id}-body`} className="min-w-0 border-t border-line px-2 py-3 sm:px-4">
          {children}
        </div>
      )}
    </section>
  );
}
