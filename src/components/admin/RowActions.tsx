"use client";

import Link from "@/components/admin/AdminLink";
import { useId, useState } from "react";

export type RowAction = {
  label: string;
  /** A link (Edit, View); `external` opens it in a new tab. */
  href?: string;
  external?: boolean;
  /** A button (Preview, Duplicate, Trash). */
  onClick?: () => void;
  danger?: boolean;
};

/**
 * A table row's own actions (Edit, Preview, Duplicate, Trash). From 640px they are a line of small links, as before. On
 * a phone (UI plan phase 1b, D-332) a row with three or more becomes one "More" button that opens them in place as a
 * list of 40px rows under it, so a thumb hits the one it means; with fewer they stay a line, each 40px tall. `name`
 * says whose actions they are ("Actions for <title>").
 */
export function RowActions({ name, actions }: { name: string; actions: RowAction[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const fold = actions.length >= 3;
  const item = (a: RowAction, cls: string) =>
    a.href ? (
      <Link prefetch={false} key={a.label} href={a.href} target={a.external ? "_blank" : undefined} rel={a.external ? "noopener" : undefined} className={`${cls} ${a.danger ? "text-danger" : ""}`}>
        {a.label}
      </Link>
    ) : (
      <button
        key={a.label}
        type="button"
        className={`${cls} ${a.danger ? "text-danger" : ""}`}
        onClick={() => {
          setOpen(false);
          a.onClick?.();
        }}
      >
        {a.label}
      </button>
    );
  return (
    <div className="mt-2">
      <div className="hidden flex-wrap gap-x-3 gap-y-1 text-xs sm:flex">{actions.map((a) => item(a, "font-semibold underline"))}</div>
      {fold ? (
        <div className="sm:hidden">
          <button type="button" aria-expanded={open} aria-controls={id} aria-label={`More actions for ${name}`} onClick={() => setOpen((o) => !o)} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-semibold text-fg">
            More <span aria-hidden="true" className={`text-fg-subtle transition-transform ${open ? "rotate-180" : ""}`}>⌄</span>
          </button>
          {open && (
            <div id={id} role="group" aria-label={`Actions for ${name}`} className="mt-2 grid divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
              {actions.map((a) => item(a, "flex min-h-11 w-full items-center px-3 text-left text-sm font-medium hover:bg-surface-muted"))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2 sm:hidden">{actions.map((a) => item(a, "inline-flex min-h-10 items-center rounded-lg border border-line px-3 text-sm font-semibold"))}</div>
      )}
    </div>
  );
}
