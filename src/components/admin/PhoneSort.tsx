import { Select } from "@/components/ui/form";

/**
 * A list's sort order as one select, for a phone (UI plan phase 3, D-335): there a table is drawn as cards, so its
 * sortable column headings are not shown. A plain GET form that keeps the page's other keys (`keep`); from 640px it is
 * hidden and the page's own sort links or headings are used.
 */
export function PhoneSort({ options, current, keep, name = "sort", label = "Sort by", className = "mb-3" }: { options: readonly (readonly [string, string])[]; current: string; keep: [string, string][]; name?: string; label?: string; className?: string }) {
  return (
    <form method="get" className={`flex items-end gap-2 sm:hidden ${className}`}>
      {keep.filter(([k]) => k !== name).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label className="grid min-w-0 flex-1 gap-1 text-sm font-medium text-fg-muted">
        {label}
        <Select name={name} defaultValue={current}>
          {options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </Select>
      </label>
      <button type="submit" className="min-h-11 shrink-0 rounded-xl border border-line-strong px-4 text-sm font-semibold text-fg">
        Sort
      </button>
    </form>
  );
}
