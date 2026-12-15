"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * What a button opens, drawn in place right under the item it belongs to instead of in a dialog over the page (UI plan
 * phase 1b, D-332: on a phone a dialog covers everything and hides what the form is about). Inside a row of buttons
 * that wraps (`flex flex-wrap`) it takes a line of its own after the row (`order-last basis-full`); in a column it
 * spans the column. The opening button carries `aria-expanded` and `aria-controls={id}`. Focus moves to the panel's
 * heading when it opens, so a keyboard or screen-reader user lands on it; Esc and Close call `onClose`, which should
 * give focus back to the opening button.
 */
export function InlinePanel({ id, open, title, onClose, children, footer, className = "" }: { id: string; open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; className?: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (open) heading.current?.focus({ preventScroll: false });
  }, [open]);
  if (!open) return null;
  return (
    <section
      id={id}
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
      className={`order-last w-full basis-full self-stretch rounded-xl border border-line bg-surface-muted p-4 text-left shadow-xs sm:p-5 ${className}`}
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <h3 ref={heading} tabIndex={-1} className="min-w-0 text-base font-semibold text-fg outline-none [overflow-wrap:anywhere]">
          {title}
        </h3>
        <button type="button" onClick={onClose} className="inline-flex min-h-10 shrink-0 items-center rounded-lg px-3 text-sm font-medium text-fg-muted hover:bg-surface-sunken hover:text-fg">
          Close
        </button>
      </div>
      {children}
      {footer && <div className="mt-4 border-t border-line pt-4">{footer}</div>}
    </section>
  );
}
