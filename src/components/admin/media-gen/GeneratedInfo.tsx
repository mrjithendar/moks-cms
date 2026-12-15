"use client";

import Link from "@/components/admin/AdminLink";
import { useEffect, useState } from "react";
import { LocalTime } from "@/components/LocalTime";
import { Button } from "@/components/ui/form";
import type { JobListItem, OutputView } from "@/lib/media-gen/jobs";
import { mediaApi, STATUS_LABEL } from "./client";

type Info = { generation: { job: JobListItem | null; output: OutputView } | null };

/** "Generated with AI" in the media library's attachment details: the prompt, the model, the job, and what to do next. */
export function GeneratedInfo({ mediaId }: { mediaId: string }) {
  const [info, setInfo] = useState<Info["generation"]>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    mediaApi<Info>(`/media/${mediaId}`).then((r) => live && setInfo(r.generation)).catch(() => live && setInfo(null));
    return () => {
      live = false;
    };
  }, [mediaId]);
  if (!info) return null;
  const { job, output } = info;

  async function feature() {
    setBusy(true);
    setNote(null);
    try {
      await mediaApi(`/outputs/${output.id}/featured`, "POST", {});
      setNote("Set as the article's featured image.");
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <p className="font-medium text-fg">Generated with AI</p>
      {job && (
        <p className="text-xs text-fg-subtle">
          {STATUS_LABEL[job.status] ?? job.status} · <LocalTime iso={job.createdAt} /> · {job.mode === "crew" ? "Visual crew" : "prompt as written"}
          {job.backend?.model ? ` · ${String(job.backend.alias)} → ${String(job.backend.model)}` : ""}
        </p>
      )}
      {job && (
        <details>
          <summary className="cursor-pointer text-fg-muted">Original request</summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs text-fg-muted">{job.prompt}</p>
        </details>
      )}
      {output.prompt && (
        <details>
          <summary className="cursor-pointer text-fg-muted">Prompt sent to the model</summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs text-fg-muted">{output.prompt}</p>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {job && (
          <>
            <Link className="link" href={`/admin/media/generate?job=${job.id}`}>Job details</Link>
            <Link className="link" href={`/admin/media/generate?reuse=${job.id}`}>Reuse the request</Link>
            {job.runId && <Link className="link" href={`/admin/crewai/runs/${job.runId}`}>Crew run</Link>}
          </>
        )}
        {job?.postId && output.kind === "image" && (
          <Button type="button" size="sm" variant="secondary" loading={busy} onClick={feature}>
            Set as featured image
          </Button>
        )}
      </div>
      {note && <p role="status" className="text-xs text-fg-muted">{note}</p>}
    </div>
  );
}
