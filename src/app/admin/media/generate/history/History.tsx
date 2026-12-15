"use client";

import Link from "@/components/admin/AdminLink";
import { useEffect, useState } from "react";
import { isActive, mediaApi, STATUS_LABEL, duration, type JobListItem } from "@/components/admin/media-gen/client";
import { Card } from "@/components/admin/ui";
import { LocalTime } from "@/components/LocalTime";
import { Alert, Select, Spinner } from "@/components/ui/form";

type Post = { id: string; title: string };

/**
 * Media → Generation history (D-319; the History tab of Generate before): every job with its prompt, crew run, state,
 * time and results, newest first, refreshed while one runs. A job opens on Generate (`?job=`).
 */
export function History({ posts }: { posts: Post[] }) {
  const [jobs, setJobs] = useState<JobListItem[] | null>(null);
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const q = new URLSearchParams(Object.entries({ status, kind }).filter(([, v]) => v));
        const r = await mediaApi<{ jobs: JobListItem[] }>(`/jobs?${q}`);
        if (stop) return;
        setJobs(r.jobs);
        setError(null);
        if (r.jobs.some((j) => isActive(j.status))) timer = setTimeout(load, 5_000);
      } catch (e) {
        if (!stop) setError((e as Error).message);
      }
    };
    void load();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [status, kind]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:max-w-md">
        <div className="min-w-0">
          <label className="sr-only" htmlFor="h-kind">Kind</label>
          <Select id="h-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Images and videos</option>
            <option value="image">Images</option>
            <option value="video">Videos</option>
          </Select>
        </div>
        <div className="min-w-0">
          <label className="sr-only" htmlFor="h-status">State</label>
          <Select id="h-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Every state</option>
            <option value="active">Running now</option>
            {["completed", "failed", "cancelled"].map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {!jobs && !error && (
        <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
          <Spinner /> Loading…
        </p>
      )}
      {jobs?.length === 0 && <Card><p className="text-sm text-fg-subtle">No generations yet. Create one in <Link href="/admin/media/generate" className="link">Generate</Link>, or use ✨ Generate in the post editor.</p></Card>}
      <ul className="space-y-2">
        {jobs?.map((j) => (
          <li key={j.id}>
            <Link href={`/admin/media/generate?job=${j.id}`} className="flex w-full min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface p-3 text-left hover:border-brand-400 sm:flex-row sm:items-center">
              <span className="flex shrink-0 gap-1">
                {j.thumbnails.slice(0, 3).map((src) => (
                  // eslint-disable-next-line @next/next/no-img-element -- admin thumbnail
                  <img key={src} src={src} alt="" loading="lazy" className="h-12 w-16 rounded object-cover" />
                ))}
                {j.thumbnails.length === 0 && <span className="flex h-12 w-16 items-center justify-center rounded bg-surface-sunken" aria-hidden="true">{j.kind === "video" ? "🎬" : "🖼️"}</span>}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-fg">{j.title}</span>
                <span className="line-clamp-2 break-words text-xs text-fg-muted">{j.prompt}</span>
                <span className="block break-words text-xs text-fg-subtle">
                  <LocalTime iso={j.createdAt} /> · {j.flow ? `Visual crew · ${j.flow}` : "Prompt as written"}
                  {posts.find((p) => p.id === j.postId) ? ` · ${posts.find((p) => p.id === j.postId)!.title.slice(0, 40)}` : ""}
                </span>
                {j.status === "failed" && <span className="block break-words text-xs text-red-600">{j.errorMessage}</span>}
              </span>
              <span className="shrink-0 text-xs text-fg-subtle sm:text-right">
                <span className="block font-medium text-fg">{STATUS_LABEL[j.status]}</span>
                {duration(j.durationMs)} · {j.outputCount}/{j.requestedCount} {j.kind === "video" ? "video" : "image(s)"}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
