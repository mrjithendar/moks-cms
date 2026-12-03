"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { formatLocal } from "@/components/LocalTime";
import type { ContentExportView } from "@/lib/content-export/jobs";

const active = (s: string) => s === "pending" || s === "running";

/**
 * The export with media files that is waiting or running, with its progress, asked for every 3 seconds until it ends;
 * then the page reloads its list (where the finished export's Download link is).
 */
export function ExportActivity({ initial, cancel }: { initial: ContentExportView; cancel: (form: FormData) => Promise<void> }) {
  const [run, setRun] = useState(initial);
  const router = useRouter();
  useEffect(() => {
    if (!active(run.status)) return;
    let stopped = false;
    const t = setInterval(async () => {
      try {
        const r = await fetch(`/api/admin/content-export/${encodeURIComponent(run.id)}`, { cache: "no-store" });
        if (!r.ok || stopped) return;
        const { export: next } = (await r.json()) as { export: ContentExportView };
        setRun(next);
        if (!active(next.status)) {
          clearInterval(t);
          router.refresh();
        }
      } catch {
        /* the next tick tries again */
      }
    }, 3000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [run.id, run.status, router]);

  const p = run.progress ?? {};
  const percent = p.total ? Math.min(100, Math.round(((p.done ?? 0) / p.total) * 100)) : null;
  return (
    <section aria-live="polite" aria-labelledby="export-activity-title" className="rounded-xl border border-sky-300 bg-surface p-5 shadow-sm sm:p-6 dark:border-sky-500/40">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="export-activity-title" className="font-semibold text-fg">
            {run.status === "pending" ? "Waiting to start: export with media files" : run.status === "running" ? "Running: export with media files" : "Export with media files"}
          </h2>
          <p className="mt-1 text-sm text-fg-muted [overflow-wrap:anywhere]">
            {run.status === "pending" ? "Queued in the background: it starts within 15 seconds. You can leave this page." : run.status === "running" ? p.message || "Working" : run.status === "completed" ? "Finished." : (run.error ?? run.status)}
          </p>
        </div>
        {active(run.status) && (
          <form action={cancel}>
            <input type="hidden" name="id" value={run.id} />
            <button type="submit" disabled={run.cancelRequested} className="text-sm font-semibold text-red-700 underline disabled:text-fg-subtle disabled:no-underline dark:text-red-400">
              {run.cancelRequested ? "Stopping…" : "Stop"}
            </button>
          </form>
        )}
      </div>
      {active(run.status) && (
        <div className="mt-4">
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
            <div className={`h-full rounded-full bg-accent ${percent === null ? "w-1/3 animate-pulse" : ""}`} style={percent === null ? undefined : { width: `${Math.max(2, percent)}%` }} />
          </div>
          <p className="mt-2 text-xs text-fg-subtle">
            Asked for {formatLocal(run.createdAt)}
            {percent !== null ? ` · ${percent}%` : ""}
            {p.bytes ? ` · ${(p.bytes / 1024 / 1024).toFixed(1)} MB of media` : ""}
          </p>
        </div>
      )}
    </section>
  );
}
