"use client";

import { bytes, type JobView, type OutputView } from "./client";

/** The results of a job: kept images and videos first (in the media library), with the reviewer's verdict on each. */
export function JobResults({ job, selected, onSelect, showRejected = true }: { job: JobView; selected: string | null; onSelect: (o: OutputView) => void; showRejected?: boolean }) {
  const kept = job.outputs.filter((o) => o.status === "accepted" && o.src);
  const pending = job.outputs.filter((o) => o.status === "succeeded" && o.previewUrl);
  const rejected = job.outputs.filter((o) => o.status === "rejected");
  const shown = kept.length ? kept : pending;
  if (!shown.length && !rejected.length) return null;
  return (
    <div className="space-y-3">
      {shown.length > 0 && (
        <ul className={`grid gap-3 ${shown.length > 1 ? "sm:grid-cols-2" : ""}`} aria-label="Results">
          {shown.map((o) => {
            const url = o.src ?? o.previewUrl!;
            const active = selected === o.id;
            return (
              <li key={o.id} className={`min-w-0 overflow-hidden rounded-xl border-2 ${active ? "border-brand-500" : "border-line"}`}>
                {o.kind === "video" ? (
                  <video src={url} controls muted loop playsInline preload="metadata" className="max-h-[45dvh] w-full bg-black" />
                ) : (
                  <button type="button" className="block w-full bg-surface-muted" onClick={() => onSelect(o)} aria-pressed={active} aria-label={`Choose image ${o.variant}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- admin preview */}
                    <img src={url} alt={String(o.metadata?.alt ?? "")} loading="lazy" decoding="async" width={o.width ?? undefined} height={o.height ?? undefined} className="h-auto max-h-[45dvh] w-full object-contain" />
                  </button>
                )}
                <div className="space-y-1 p-2 text-xs text-fg-subtle">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {o.width && o.height ? `${o.width}×${o.height} · ` : ""}
                      {bytes(o.sizeBytes)}
                    </span>
                    {o.kind === "video" && (
                      <label className="flex items-center gap-1">
                        <input type="radio" checked={active} onChange={() => onSelect(o)} /> Choose
                      </label>
                    )}
                  </div>
                  <Verdict o={o} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {showRejected && rejected.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">{rejected.length} turned down by the reviewer</summary>
          <ul className="mt-2 space-y-1 text-xs text-fg-subtle">
            {rejected.map((o) => (
              <li key={o.id}>
                Attempt {o.attempt}, image {o.variant}: {issuesOf(o).join("; ") || "did not match the brief"}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const issuesOf = (o: OutputView): string[] => (Array.isArray(o.review?.issues) ? (o.review.issues as unknown[]).map(String) : []);

function Verdict({ o }: { o: OutputView }) {
  if (!o.review) return null;
  const issues = issuesOf(o);
  const score = typeof o.review.score === "number" ? Math.round(o.review.score * 100) : null;
  return (
    <p className="break-words">
      {o.review.checked === false ? "Not checked" : `Reviewer: ${score !== null ? `${score}% match` : "checked"}`}
      {issues.length ? ` · ${issues.slice(0, 2).join("; ")}` : ""}
    </p>
  );
}
