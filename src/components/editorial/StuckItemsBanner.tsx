import Link from "next/link";
import type { StuckItem } from "@/lib/editorial/stuck-alerts";

/**
 * D-192: the items stuck past the owner's threshold (Editorial → Editorial Settings → Editorial Notifications → Stuck items), oldest first, each
 * with its step, how long, the reason and a link. Nothing is drawn while the threshold is off or nothing is stuck.
 */
export function StuckItemsBanner({ items, afterHours, settingsHref }: { items: StuckItem[]; afterHours: number | null; settingsHref: string }) {
  if (afterHours === null || !items.length) return null;
  const shown = items.slice(0, 10);
  return (
    <section aria-label="Stuck items" role="status" className="mb-4 rounded-lg border border-warning-line bg-warning-soft px-4 py-3 text-sm text-warning-strong">
      <p className="font-semibold">
        {items.length} item{items.length === 1 ? " has" : "s have"} been stuck for more than {afterHours} hour{afterHours === 1 ? "" : "s"}.{" "}
        <Link className="font-normal underline" href={settingsHref}>
          Threshold
        </Link>
      </p>
      <ul className="mt-1 space-y-1">
        {shown.map((i) => (
          <li key={i.id} className="[overflow-wrap:anywhere]">
            <Link className="font-medium underline" href={i.href}>
              {i.title}
            </Link>{" "}
            · {i.kind === "failed" ? "failed: " : ""}
            {i.step} for {i.hours} h{i.reason ? ` · ${i.reason.slice(0, 240)}` : ""}
          </li>
        ))}
      </ul>
      {items.length > shown.length && <p className="mt-1">…and {items.length - shown.length} more on the Pipeline.</p>}
    </section>
  );
}
