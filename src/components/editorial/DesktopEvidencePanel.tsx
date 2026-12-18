import { Card } from "@/components/admin/ui";
import type { DesktopEvidenceView } from "@/lib/lab/desktop-evidence";

/**
 * KAN-252 (D-452): "Lab desktop evidence" on a draft's review page. Runs submitted from the worker-4 Lab desktop for
 * this draft, each against the draft as it is now: "For this revision" only when the run named the current revision,
 * its countersignature checks and it has not expired; "Stale" when the draft changed since; refused submissions with
 * their reason. It never edits, verifies or publishes the draft, and public pages don't show it.
 */

const STATUS: Record<DesktopEvidenceView["status"], { words: string; cls: string }> = {
  current: { words: "For this revision", cls: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" },
  stale: { words: "Stale: the draft changed since, or the evidence expired", cls: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" },
  rejected: { words: "Refused", cls: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200" },
  invalidated: { words: "Invalidated", cls: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200" },
  integrity: { words: "Integrity check failed", cls: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200" },
};
const short = (revision: string | null) => (revision ? revision.replace(/^sha256:/, "").slice(0, 12) : "none");
const dt = (iso: string | null) => (iso ? new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "unknown");

export function DesktopEvidencePanel({ currentRevision, runs }: { currentRevision: string | null; runs: DesktopEvidenceView[] }) {
  return (
    <Card className="space-y-3" id="lab-desktop-evidence">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-fg">Lab desktop evidence</h2>
        <p className="text-xs text-fg-subtle">Draft revision now: {short(currentRevision)}</p>
      </div>
      <p className="text-sm text-fg-muted">
        Runs the site owner did on the MOKS Lab desktop (worker-4) and submitted for this draft. They are attested by the operator, not signed by a sandbox, and count only for the revision they name.
      </p>
      <ul className="space-y-3">
        {runs.map((r) => (
          <li key={r.id} className="space-y-2 rounded-md border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS[r.status].cls}`}>{STATUS[r.status].words}</span>
              <span className="text-sm font-medium text-fg">{r.title}</span>
            </div>
            <p className="text-xs text-fg-subtle">
              Run finished {dt(r.finishedAt)}, for revision {short(r.revision)}
              {r.expiresAt ? `, valid until ${dt(r.expiresAt)}` : ""}
              {r.reason ? `. Reason: ${r.reason}` : ""}
            </p>
            {r.items.map((it, i) =>
              it.command ? (
                <details key={i} className="text-xs">
                  <summary className="cursor-pointer font-mono text-fg">
                    $ {it.command.split("\n")[0]}
                    {it.timedOut ? " (timed out)" : it.exitCode === null ? "" : ` (exit ${it.exitCode})`}
                  </summary>
                  <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-surface-muted p-2 text-fg-muted">{it.output || "(no output)"}</pre>
                </details>
              ) : null,
            )}
            {r.media.some((m) => m.src) && (
              <div className="flex flex-wrap gap-2">
                {r.media.map((m) =>
                  m.src ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={m.mediaId} src={m.src} alt={m.alt} className="max-h-48 rounded border border-line" />
                  ) : null,
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
