"use client";

import Link from "@/components/admin/AdminLink";
import { useEffect, useState } from "react";
import { saveGeneratedAlt } from "@/app/admin/_actions/shared";
import { Alert, Button, Field, Input, Spinner } from "@/components/ui/form";
import type { FeaturedImage } from "@/db/schema";
import { JOB_TYPE_LABEL, STAGE_LABEL, stagesFor, type Stage } from "@/lib/media-gen/job-types";
import { isActive, mediaApi, useJob } from "./client";

/** "12 s", "1 min 5 s". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * The status of one generation job (D-147), small enough to sit in the cover panel or above the text while the author
 * keeps working: the job's type, its real stages (Queued → Preparing content → Generating image → Validating result →
 * Saving image → Completed), when it started and how long it has run, why it failed. Cancel while it runs, try again
 * when it failed, and once it is done: the image, its alt text (written from the image; required), and approve
 * (Use as cover / Insert), Regenerate or Dismiss. Nothing in the post changes until the author approves and saves.
 */
export function MediaJobCard({
  jobId,
  acceptLabel,
  onAccept,
  onDismiss,
  onReplaced,
  target,
  replacing = false,
}: {
  jobId: string;
  acceptLabel: string;
  onAccept: (image: FeaturedImage) => void;
  onDismiss: () => void;
  /** Regenerate or Try again started another job: follow that one. */
  onReplaced: (jobId: string) => void;
  /** What approving does, for the audit log (featured image or inserted into the text). */
  target: "featured" | "inline";
  /** Approving replaces an image the author already chose (the cover): say so. */
  replacing?: boolean;
}) {
  const { job, error: pollError, refresh } = useJob(jobId);
  const [alt, setAlt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const active = !job || isActive(job.status);

  // The elapsed time ticks while the job runs (the job itself is polled by useJob).
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  const image = job?.outputs.find((o) => o.status === "accepted" && o.src) ?? null;
  const altText = alt ?? String(image?.metadata?.alt ?? "");
  const stage: Stage = job?.stage ?? "queued";
  const stages = job ? stagesFor(job.jobType) : [];
  const at = stages.indexOf(stage);
  const started = job ? new Date(job.createdAt) : null;
  const ran = job ? (job.completedAt ? new Date(job.completedAt).getTime() : now) - new Date(job.createdAt).getTime() : 0;

  async function act(what: "cancel" | "retry") {
    setBusy(true);
    setError(null);
    try {
      if (what === "cancel") {
        await mediaApi(`/jobs/${jobId}/cancel`, "POST", {});
        refresh();
      } else {
        const r = await mediaApi<{ job: { id: string } }>(`/jobs/${jobId}/retry`, "POST", {});
        setAlt(null);
        onReplaced(r.job.id);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!image?.src || !image.mediaId || !image.width || !image.height || !altText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (altText.trim() !== String(image.metadata?.alt ?? "")) {
        const r = await saveGeneratedAlt(image.mediaId, altText.trim());
        if (!r.ok) throw new Error(r.error);
      }
      await mediaApi(`/outputs/${image.id}/used`, "POST", { target }).catch(() => undefined); // audit only
      onAccept({ src: image.src, alt: altText.trim(), width: image.width, height: image.height });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={`${job ? JOB_TYPE_LABEL[job.jobType] : "Image"} generation`} className="space-y-3 rounded-xl border border-line bg-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-semibold text-fg">{job ? JOB_TYPE_LABEL[job.jobType] : "Starting…"}</p>
        {started && (
          <p className="text-xs text-fg-subtle">
            Started {started.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {elapsed(ran)}
          </p>
        )}
      </div>

      {job && stage !== "failed" && stage !== "cancelled" && (
        <ol className="flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Stages">
          {stages.map((s, i) => (
            <li key={s} aria-current={s === stage ? "step" : undefined} className={i < at || stage === "completed" ? "text-fg-muted" : s === stage ? "flex items-center gap-1 font-semibold text-fg" : "text-fg-subtle"}>
              {s === stage && active && <Spinner />}
              {i < at || stage === "completed" ? "✓ " : ""}
              {STAGE_LABEL[s]}
            </li>
          ))}
        </ol>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {STAGE_LABEL[stage]}
      </p>

      {job?.status === "failed" && <Alert>{job.errorMessage ?? "The generation failed."}</Alert>}
      {job?.status === "cancelled" && <p className="text-sm text-fg-muted">Cancelled.</p>}
      {(error || pollError) && <Alert>{error ?? pollError}</Alert>}

      {image && job?.status === "completed" && (
        <div className="space-y-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- preview of the kept image */}
          <img src={image.src!} alt={altText} loading="lazy" decoding="async" width={image.width ?? undefined} height={image.height ?? undefined} className="h-auto w-full rounded-lg border border-line" />
          <Field label="Alt text" htmlFor={`alt-${jobId}`} hint="Written from the finished image. Check it describes what you see.">
            <Input id={`alt-${jobId}`} value={altText} onChange={(e) => setAlt(e.target.value)} maxLength={300} required />
          </Field>
          {replacing && <p className="text-xs text-fg-subtle">“{acceptLabel}” replaces the current image in the editor; the old one stays in the media library. The post changes only when you save it.</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {active && (
          <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => act("cancel")} disabled={!job}>
            Cancel
          </Button>
        )}
        {image && job?.status === "completed" && (
          <Button type="button" size="sm" loading={busy} onClick={approve} disabled={!altText.trim()}>
            {acceptLabel}
          </Button>
        )}
        {job && !active && (
          <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => act("retry")}>
            {job.status === "completed" ? "Regenerate" : "Try again"}
          </Button>
        )}
        {job && !active && (
          <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        )}
        {job?.runId && (
          <Link className="link text-xs" href={`/admin/crewai/runs/${job.runId}`} target="_blank">
            Run log
          </Link>
        )}
      </div>
      {active && <p className="text-xs text-fg-subtle">You can keep working: it runs in the background.</p>}
    </section>
  );
}
