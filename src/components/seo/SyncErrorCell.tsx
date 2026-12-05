"use client";

import { useState } from "react";
import { Popover } from "./Popover";

/**
 * Sync history › Error or note: a compact chip (error code + first line) that opens the full message on hover, keyboard
 * focus or tap (the shared accessible Popover: tooltip on hover/focus, dialog with a copy button on click/tap). Red only
 * for a failed run; a partial run's reason is amber, and the note of a skipped or succeeded run (no tracked keywords,
 * nothing to buy, GA4 no data) is neutral.
 */
export function SyncErrorCell({ error, errorCode, correlationId, job, status }: { error: string | null; errorCode: string | null; correlationId: string; job: string; status?: string }) {
  const [copied, setCopied] = useState(false);
  if (!error) return <span className="text-fg-subtle">—</span>;
  const failed = !status || status === "failed";
  const chip = failed ? "bg-danger-soft text-danger" : status === "partial" ? "bg-warning-soft text-warning-strong" : "bg-surface-sunken text-fg-muted";
  const what = failed ? "error" : "note";
  const first = error.split("\n")[0]!.trim();
  const short = first.length > 48 ? `${first.slice(0, 46)}…` : first;
  return (
    <Popover
      label={`${job} ${what}${errorCode ? ` (${errorCode})` : ""}: full message`}
      trigger={
        <span className="inline-flex max-w-[16rem] items-center gap-1.5 text-left text-xs">
          {errorCode && <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[0.7rem] font-semibold ${chip}`}>{errorCode}</span>}
          <span className="truncate text-fg-muted">{short}</span>
        </span>
      }
    >
      {(mode) => (
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-xs font-semibold text-fg">
            {errorCode ? <span className={`rounded px-1.5 py-0.5 font-mono ${chip}`}>{errorCode}</span> : null}
            <span>{job}</span>
          </p>
          <p className="max-h-60 overflow-auto whitespace-pre-wrap text-xs leading-relaxed text-fg [overflow-wrap:anywhere]">{error}</p>
          <p className="text-[0.7rem] text-fg-subtle">
            Correlation id <span className="font-mono">{correlationId}</span> (search it in the logs)
          </p>
          {mode === "click" && (
            <button
              type="button"
              className="rounded-md border border-line px-2 py-1 text-xs font-medium text-fg hover:bg-surface-sunken"
              onClick={() => {
                void navigator.clipboard?.writeText(`${errorCode ?? ""} ${error}\ncorrelation id: ${correlationId}`.trim()).then(() => setCopied(true), () => setCopied(false));
              }}
            >
              {copied ? "Copied" : `Copy ${what}`}
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}
