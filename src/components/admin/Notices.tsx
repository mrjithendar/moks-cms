import type { ReactNode } from "react";

export type Notice = { key: string; title: ReactNode; body?: ReactNode };

/**
 * Several notices about one page in one banner instead of a banner each (UI plan phase 5, D-336): one notice reads as
 * a title and its line; more read as a short list under "N things need a look". Nothing when there are none.
 */
export function Notices({ items, tone = "warning", className = "mb-6" }: { items: Notice[]; tone?: "warning" | "info" | "danger" | "neutral"; className?: string }) {
  if (items.length === 0) return null;
  const box = { warning: "border-warning-line bg-warning-soft text-warning-strong", info: "border-info-line bg-info-soft text-info-strong", danger: "border-danger-line bg-danger-soft text-danger-strong", neutral: "border-line bg-surface-muted text-fg-muted" }[tone];
  return (
    <div role="status" className={`rounded-xl border px-4 py-3 text-sm ${box} ${className}`}>
      {items.length === 1 ? (
        <>
          <p className="font-semibold">{items[0]!.title}</p>
          {items[0]!.body && <div className="mt-1 [overflow-wrap:anywhere]">{items[0]!.body}</div>}
        </>
      ) : (
        <>
          <p className="font-semibold">{items.length} things need a look</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-5">
            {items.map((n) => (
              <li key={n.key} className="[overflow-wrap:anywhere]">
                <span className="font-medium">{n.title}</span>
                {n.body && <> {n.body}</>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
