"use client";

import Link from "@/components/admin/AdminLink";
import { useState } from "react";
import { Alert, Button, Spinner } from "@/components/ui/form";
import { duration, isActive, mediaApi, STATUS_LABEL, type JobView } from "./client";

const STEP_LABEL: Record<string, string> = { brief: "Planning the brief", prompt: "Writing the prompt", generate: "Generating", review: "Reviewing", metadata: "Writing the details", store: "Saving to the media library" };

/** Where a job is: its state, step and progress; cancel while it runs; why it failed. */
export function JobProgress({ job, onChanged, showLinks = true }: { job: JobView; onChanged: () => void; showLinks?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = isActive(job.status);

  async function act(what: "cancel" | "retry") {
    setBusy(true);
    setError(null);
    try {
      await mediaApi(`/jobs/${job.id}/${what}`, "POST", {});
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm font-medium">
          {active && <Spinner />}
          <span>
            {STATUS_LABEL[job.status] ?? job.status}
            {active && job.step ? `: ${STEP_LABEL[job.step] ?? job.step}` : ""}
          </span>
        </p>
        <p className="text-xs text-fg-subtle">
          {job.mode === "crew" ? "Visual crew" : "Prompt as written"}
          {job.durationMs !== null ? ` · ${duration(job.durationMs)}` : ""}
        </p>
      </div>
      {active && (
        <div className="h-2 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.progress} aria-label="Progress">
          <div className="h-full rounded-full bg-brand-500 transition-[width] duration-500" style={{ width: `${Math.max(job.progress, 5)}%` }} />
        </div>
      )}
      {job.message && <p className="break-words text-sm text-fg-muted">{job.message}</p>}
      {job.status === "failed" && <Alert>{job.errorMessage ?? "The generation failed."}</Alert>}
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        {active && (
          <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => act("cancel")}>
            Cancel
          </Button>
        )}
        {(job.status === "failed" || job.status === "cancelled") && (
          <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => act("retry")}>
            Try again
          </Button>
        )}
        {showLinks && job.runId && (
          <Link className="link text-sm" href={`/admin/crewai/runs/${job.runId}`} target="_blank">
            Run log
          </Link>
        )}
        {active && <span className="text-xs text-fg-subtle">It keeps running if you close this; find it under Media → Generate.</span>}
      </div>
    </div>
  );
}
