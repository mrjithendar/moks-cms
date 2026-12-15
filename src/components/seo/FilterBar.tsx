import Link from "@/components/admin/AdminLink";
import { FilterSelect } from "./FilterSelect";

export type FilterOption = { label: string; href: string; active: boolean; count?: number };

/**
 * A compact bar of filter chips above a list (Editorial → SEO, D-168): one line per filter, its name then its
 * values as links; the chosen value is marked. Filters, not navigation: they narrow the list on the same page, so they
 * are never drawn as another row of tabs. On a phone a group of more than five values is one drop-down instead of rows
 * of chips (UI plan phase 5, D-336).
 */
export function FilterBar({ label, groups }: { label: string; groups: { label: string; options: FilterOption[] }[] }) {
  return (
    <div role="group" aria-label={label} className="mb-4 space-y-2.5 rounded-xl border border-line bg-surface p-3 shadow-xs">
      {groups.map((g) => {
        const long = g.options.length > 5;
        return (
        <div key={g.label} className={`flex flex-wrap gap-x-3 gap-y-1.5 ${long ? "items-center sm:items-baseline" : "items-baseline"}`}>
          <span className="min-w-20 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{g.label}</span>
          {long && <FilterSelect label={g.label} options={g.options} />}
          <ul aria-label={g.label} className={`flex min-w-0 flex-1 flex-wrap gap-1.5 ${long ? "max-sm:hidden" : ""}`}>
            {g.options.map((o) => (
              <li key={o.href} className="max-w-full">
                <Link
                  href={o.href}
                  aria-current={o.active ? "true" : undefined}
                  className={`inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    o.active ? "border-transparent bg-accent-soft font-semibold text-accent-text" : "border-line-strong bg-surface text-fg-muted hover:bg-surface-sunken hover:text-fg"
                  }`}
                >
                  <span className="min-w-0 truncate">{o.label}</span>
                  {o.count !== undefined && <span className="tabular-nums opacity-75">{o.count}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        );
      })}
    </div>
  );
}
