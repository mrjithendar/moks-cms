"use client";

/**
 * Topics' status filter as one dropdown (KAN-103), in place of the status chips and their "More" row. It is a field
 * of the page's GET filter form: changing it submits the form at once, and Apply still works without JavaScript.
 */
export function TopicStatusSelect({ value, options, className }: { value: string; options: { id: string; label: string; count: number; group?: string }[]; className?: string }) {
  const groups = [...new Set(options.map((o) => o.group ?? ""))];
  const render = (o: { id: string; label: string; count: number }) => (
    <option key={o.id} value={o.id}>
      {o.label} ({o.count.toLocaleString("en-GB")})
    </option>
  );
  return (
    <select name="status" defaultValue={value} className={className} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
      {groups.map((g) => {
        const items = options.filter((o) => (o.group ?? "") === g);
        return g ? <optgroup key={g} label={g}>{items.map(render)}</optgroup> : items.map(render);
      })}
    </select>
  );
}
