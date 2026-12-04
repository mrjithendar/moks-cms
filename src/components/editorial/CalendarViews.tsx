import Link from "next/link";

const VIEWS = [
  { id: "calendar", href: "/admin/calendar", label: "Calendar" },
  { id: "pipeline", href: "/admin/calendar/pipeline", label: "Pipeline" },
  { id: "topics", href: "/admin/calendar/topics", label: "Topics" },
  { id: "results", href: "/admin/calendar/results", label: "Results" },
] as const;

/** The editorial calendar's views (D-155): the calendar and list, the pipeline board, topic discovery and results (D-156). */
export function CalendarViews({ current }: { current: (typeof VIEWS)[number]["id"] }) {
  return (
    <nav aria-label="Editorial calendar views" className="mb-4 flex flex-wrap gap-2">
      {VIEWS.map((v) => (
        <Link
          key={v.id}
          href={v.href}
          aria-current={v.id === current ? "page" : undefined}
          className={`inline-flex min-h-9 items-center rounded-full border px-3 text-sm font-medium ${v.id === current ? "border-transparent bg-accent-soft text-accent-text" : "border-line-strong bg-surface text-fg-muted hover:bg-surface-sunken hover:text-fg"}`}
        >
          {v.label}
        </Link>
      ))}
    </nav>
  );
}
