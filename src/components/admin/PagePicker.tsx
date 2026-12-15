"use client";

import { useRouter } from "next/navigation";
import { useMayLeave } from "@/components/admin/SettingsSections";
import { inputClass } from "@/components/ui/form";

export type PagePickerOption = { id: string; label: string; href: string };

/**
 * A labelled select of related pages, drawn above a page's content (D-305: the admin menu holds one item for a
 * workspace, with no sub-items, tabs or second sidebar; this is how its other pages are reached). Choosing an option
 * opens its page, asking first when a form inside has unsaved changes (useUnsavedChanges). Each option carries its
 * address as `data-href`, so the page's markup still says where every choice goes.
 */
export function PagePicker({ label, options, current }: { label: string; options: readonly PagePickerOption[]; current: string }) {
  const router = useRouter();
  const mayLeave = useMayLeave();
  const choose = (id: string) => {
    const target = options.find((o) => o.id === id);
    if (!target || id === current || !mayLeave()) return;
    router.push(target.href);
  };
  return (
    <nav aria-label={label} className="mb-6 min-w-0">
      <label className="block max-w-sm">
        <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">{label}</span>
        <select value={current} onChange={(e) => choose(e.target.value)} className={inputClass}>
          {options.map((o) => (
            <option key={o.id} value={o.id} data-href={o.href}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}
