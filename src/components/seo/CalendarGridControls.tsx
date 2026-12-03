"use client";

/** Interactive chip inside the Month/Week grid: clicking jumps to and expands the matching item card below. */
export function CalendarGridChip({
  id,
  title,
  time,
  tooltip,
  className,
}: {
  id: string;
  title: string;
  time: string | null;
  tooltip: string;
  className: string;
}) {
  return (
    <button
      type="button"
      title={tooltip}
      onClick={() => window.dispatchEvent(new CustomEvent("calendar:open-item", { detail: { id } }))}
      className={`block w-full cursor-pointer rounded px-1 py-0.5 text-left text-xs [overflow-wrap:anywhere] transition-opacity hover:opacity-85 ${className}`}
    >
      {time && <span className="font-semibold tabular-nums">{time} </span>}
      {title}
    </button>
  );
}

/** Quick "+" button on a calendar day cell: scrolls to Add Item and pre-fills that date. */
export function CalendarDayAddButton({ date }: { date: string }) {
  return (
    <button
      type="button"
      aria-label={`Plan an article for ${date}`}
      title={`Add item on ${date}`}
      onClick={() => window.dispatchEvent(new CustomEvent("calendar:prefill-date", { detail: { date } }))}
      className="rounded px-1 text-xs font-medium text-fg-subtle opacity-60 transition-opacity hover:bg-surface-sunken hover:text-fg hover:opacity-100"
    >
      +
    </button>
  );
}
