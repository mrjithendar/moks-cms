import type { ReactNode } from "react";

export type MlModelRow = { key: string; title: ReactNode; uses: ReactNode; control: ReactNode };

/**
 * One line per model in Settings → ML & retrieval: its name, what it uses now and why, and its override. Shared by
 * the SEO models (MlSettingsCard) and moks-rag's (RagMlCard).
 */
export function MlModelRows({ rows }: { rows: MlModelRow[] }) {
  return (
    <ul className="mt-3 divide-y divide-line">
      {rows.map((r) => (
        <li key={r.key} className="grid gap-1 py-2 text-sm lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_auto] lg:items-center lg:gap-3">
          <span className="font-medium text-fg">{r.title}</span>
          <span className="min-w-0 break-words text-fg-muted">{r.uses}</span>
          {r.control}
        </li>
      ))}
    </ul>
  );
}
