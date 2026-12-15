"use client";

import { useRouter } from "next/navigation";
import { useId } from "react";
import type { FilterOption } from "./FilterBar";

/**
 * A filter bar's long group as one drop-down on a phone (UI plan phase 5, D-336: Content opportunities' eleven category
 * chips took three rows). Choosing a value opens its address, as tapping its chip does.
 */
export function FilterSelect({ label, options }: { label: string; options: FilterOption[] }) {
  const router = useRouter();
  const id = useId();
  const current = options.find((o) => o.active)?.href ?? "";
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3 sm:hidden">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <select
        id={id}
        value={current}
        onChange={(e) => router.push(e.target.value)}
        className="min-h-11 w-full min-w-0 rounded-lg border border-line-strong bg-surface px-3 text-base text-fg"
      >
        {!current && <option value="">Choose…</option>}
        {options.map((o) => (
          <option key={o.href} value={o.href}>
            {o.label}
            {o.count !== undefined ? ` (${o.count})` : ""}
          </option>
        ))}
      </select>
    </div>
  );
}
