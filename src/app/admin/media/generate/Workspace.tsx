"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { isActive, mediaApi, STATUS_LABEL, duration, useCapabilities, useJob, type JobListItem, type JobView, type OutputView } from "@/components/admin/media-gen/client";
import { canSubmit, GenerationForm, initialValues, requestBody, withPurpose, type FormValues } from "@/components/admin/media-gen/GenerationForm";
import { JobProgress } from "@/components/admin/media-gen/JobProgress";
import { JobResults } from "@/components/admin/media-gen/JobResults";
import { Card } from "@/components/admin/ui";
import { LocalTime } from "@/components/LocalTime";
import { Alert, Button, buttonClass, Field, Select, Spinner } from "@/components/ui/form";

type Post = { id: string; title: string };

/** The values a past job was made with, for "Reuse the request". */
function valuesFrom(job: JobView): FormValues {
  const r = job.request as Record<string, unknown> & { controls?: Record<string, string> };
  const c = r.controls ?? {};
  return initialValues({
    kind: job.kind === "video" ? "video" : "image",
    purpose: job.purpose,
    preset: job.preset ?? "",
    source: job.source as FormValues["source"],
    prompt: job.prompt,
    size: String(r.size ?? ""),
    count: job.requestedCount,
    quality: String(r.quality ?? ""),
    outputFormat: String(r.outputFormat ?? ""),
    transparent: r.background === "transparent",
    seconds: String(r.seconds ?? ""),
    mode: job.mode,
    review: r.review !== false,
    enhance: r.enhance !== false,
    composition: c.composition ?? "",
    lighting: c.lighting ?? "",
    camera: c.camera ?? "",
    setting: c.setting ?? "",
    palette: c.palette ?? "",
    avoid: c.avoid ?? "",
  });
}

const TABS = [
  ["create", "Create"],
  ["history", "History"],
] as const;

export function Workspace({ posts, initialJobId, initialPostId, reuse, initialTab }: { posts: Post[]; initialJobId: string | null; initialPostId: string | null; reuse: JobView | null; initialTab: "create" | "history" }) {
  const { caps, error: capsError, reload } = useCapabilities(true);
  const [tab, setTab] = useState<"create" | "history">(initialTab);
  const [values, setValues] = useState<FormValues>(() => (reuse ? valuesFrom(reuse) : initialValues({ source: initialPostId ? "summary" : "prompt" })));
  const [postId, setPostId] = useState<string>(initialPostId ?? "");
  const [jobId, setJobId] = useState<string | null>(initialJobId);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { job, error: jobError, refresh } = useJob(jobId);
  const post = posts.find((p) => p.id === postId) ?? null;

  const open = useCallback((id: string) => {
    setJobId(id);
    setSelected(null);
    setTab("create");
    window.history.replaceState(null, "", `/admin/media/generate?job=${id}`);
  }, []);

  async function generate() {
    if (!caps || busy) return;
    setBusy(true);
    setError(null);
    try {
      const slugContext = post ? `posts/generated` : "generated";
      const r = await mediaApi<{ job: { id: string }; existing: boolean }>("/jobs", "POST", requestBody(values, caps, { postId: post?.id, context: slugContext }));
      open(r.job.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function setKind(kind: "image" | "video") {
    setValues((v) => ({ ...withPurpose(v, kind === "video" ? "clip" : "featured"), kind, reference: null }));
  }

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Generate media" className="flex gap-1 border-b border-line">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`-mb-px min-h-11 border-b-2 px-4 text-sm font-medium ${tab === id ? "border-brand-500 text-fg" : "border-transparent text-fg-subtle hover:text-fg"}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === "create" ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Card className="min-w-0">
            <div className="space-y-4">
              {(error || capsError) && <Alert>{error ?? capsError}</Alert>}
              {!caps && !capsError && (
                <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
                  <Spinner /> Asking LiteLLM what the models offer…
                </p>
              )}
              {caps && (
                <>
                  <fieldset className="flex flex-wrap gap-2">
                    <legend className="sr-only">Kind</legend>
                    {(["image", "video"] as const).map((k) => (
                      <label key={k} className={`flex min-h-11 cursor-pointer items-center rounded-lg border px-4 text-sm font-medium ${values.kind === k ? "border-brand-500 text-fg" : "border-line text-fg-subtle"}`}>
                        <input type="radio" name="kind" className="sr-only" checked={values.kind === k} onChange={() => setKind(k)} />
                        {k === "image" ? "Image" : "Video"}
                      </label>
                    ))}
                  </fieldset>
                  <Field label="Article (optional)" htmlFor="ws-post" hint="Generate from an article; its images can then be set as the featured image.">
                    <Select id="ws-post" value={postId} onChange={(e) => { setPostId(e.target.value); setValues((v) => ({ ...v, source: e.target.value ? "summary" : "prompt" })); }}>
                      <option value="">No article</option>
                      {posts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title.slice(0, 90)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {!(values.kind === "image" ? caps.image.enabled : caps.video.enabled) ? (
                    <Alert tone="info">
                      {values.kind === "image" ? caps.image.reason : caps.video.reason}{" "}
                      <button type="button" className="underline" onClick={reload}>
                        Check again
                      </button>
                      {caps.litellmUi && (
                        <>
                          {" · "}
                          <a className="underline" href={caps.litellmUi} target="_blank" rel="noopener">
                            Open LiteLLM
                          </a>
                        </>
                      )}
                    </Alert>
                  ) : (
                    <>
                      <GenerationForm values={values} onChange={setValues} caps={caps} article={post} disabled={busy} idPrefix="ws" />
                      <Button type="button" onClick={generate} disabled={busy || !canSubmit(values, caps, Boolean(post))} loading={busy}>
                        Generate
                      </Button>
                    </>
                  )}
                </>
              )}
            </div>
          </Card>
          <Card className="min-w-0">
            {!jobId ? (
              <p className="text-sm text-fg-subtle">The job appears here. Generation runs in the background: you can leave this page and find it in History.</p>
            ) : !job ? (
              <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
                <Spinner /> Loading the job…
              </p>
            ) : (
              <JobPanel job={job} posts={posts} selected={selected} onSelect={setSelected} onChanged={refresh} onReuse={() => { setValues(valuesFrom(job)); setPostId(job.postId ?? ""); }} onRepeated={open} />
            )}
            {jobError && <Alert>{jobError}</Alert>}
          </Card>
        </div>
      ) : (
        <History posts={posts} onOpen={open} />
      )}
    </div>
  );
}

function JobPanel({ job, posts, selected, onSelect, onChanged, onReuse, onRepeated }: { job: JobView; posts: Post[]; selected: string | null; onSelect: (id: string) => void; onChanged: () => void; onReuse: () => void; onRepeated: (id: string) => void }) {
  const kept = job.outputs.filter((o) => o.status === "accepted" && o.src);
  const chosen: OutputView | null = kept.find((o) => o.id === selected) ?? kept[0] ?? null;
  const [note, setNote] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const post = posts.find((p) => p.id === job.postId);

  async function act(what: "featured" | "repeat") {
    setBusy(what);
    setNote(null);
    try {
      if (what === "featured" && chosen) {
        await mediaApi(`/outputs/${chosen.id}/featured`, "POST", {});
        setNote({ tone: "success", text: `Set as the featured image of “${post?.title ?? "the article"}”.` });
      } else if (what === "repeat") {
        const r = await mediaApi<{ job: { id: string } }>(`/jobs/${job.id}/retry`, "POST", {});
        onRepeated(r.job.id);
      }
    } catch (e) {
      setNote({ tone: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="break-words font-semibold text-fg">{job.title}</h2>
        <p className="text-xs text-fg-subtle">
          <LocalTime iso={job.createdAt} /> · {job.flow ?? "Prompt as written"}
          {post ? ` · ${post.title.slice(0, 60)}` : ""}
        </p>
      </div>
      <JobProgress job={job} onChanged={onChanged} />
      <JobResults job={job} selected={chosen?.id ?? null} onSelect={(o) => onSelect(o.id)} />
      {chosen && (
        <div className="space-y-2 rounded-lg border border-line p-3 text-sm">
          {chosen.metadata?.title ? <p className="break-words font-medium">{String(chosen.metadata.title)}</p> : null}
          <p className="break-words text-fg-muted">
            <span className="font-medium">Alt text: </span>
            {String(chosen.metadata?.alt ?? "") || <span className="text-amber-700 dark:text-amber-300">none yet: write it in the media library</span>}
          </p>
          {chosen.metadata?.caption ? <p className="break-words text-fg-muted">{String(chosen.metadata.caption)}</p> : null}
          {Array.isArray(chosen.metadata?.tags) && chosen.metadata.tags.length > 0 && <p className="break-words text-xs text-fg-subtle">{(chosen.metadata.tags as string[]).join(", ")}</p>}
          <div className="flex flex-wrap gap-2">
            {chosen.src && (
              <a href={chosen.src} download className={buttonClass("ghost", "sm")}>
                Download
              </a>
            )}
            {chosen.src && (
              <Link href={`/admin/media?q=${encodeURIComponent(chosen.src.split("/").pop() ?? "")}`} className={buttonClass("ghost", "sm")}>
                Edit details or delete
              </Link>
            )}
            {chosen.kind === "image" && job.postId && (
              <Button type="button" size="sm" loading={busy === "featured"} onClick={() => act("featured")}>
                Set as featured image
              </Button>
            )}
          </div>
        </div>
      )}
      {note && <Alert tone={note.tone}>{note.text}</Alert>}
      <div className="flex flex-wrap gap-2">
        {!isActive(job.status) && (
          <Button type="button" size="sm" variant="secondary" loading={busy === "repeat"} onClick={() => act("repeat")}>
            Generate again
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onReuse}>
          Reuse the request
        </Button>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-fg-muted">Request, brief and prompt</summary>
        <dl className="mt-2 space-y-2 text-xs">
          <div>
            <dt className="font-medium">Request</dt>
            <dd className="whitespace-pre-wrap break-words text-fg-muted">{job.prompt}</dd>
          </div>
          {job.finalPrompt && (
            <div>
              <dt className="font-medium">Prompt sent to the model</dt>
              <dd className="whitespace-pre-wrap break-words text-fg-muted">{job.finalPrompt}</dd>
            </div>
          )}
          {job.brief && (
            <div>
              <dt className="font-medium">Brief</dt>
              <dd>
                <ul className="text-fg-muted">
                  {Object.entries(job.brief).map(([k, v]) => (
                    <li key={k} className="break-words">
                      <span className="capitalize">{k.replace(/_/g, " ")}</span>: {Array.isArray(v) ? v.join(", ") : String(v)}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
          <div>
            <dt className="font-medium">Parameters</dt>
            <dd className="break-words text-fg-muted">
              {[job.purpose, job.preset, job.request.size, job.request.quality, job.request.outputFormat, job.request.background].filter(Boolean).join(" · ")} · {job.requestedCount} asked, {job.outputCount} kept
              {job.backend?.alias ? ` · ${String(job.backend.alias)}${job.backend.model ? ` → ${String(job.backend.model)}` : ""}` : ""}
            </dd>
          </div>
          <div>
            <dt className="font-medium">Usage</dt>
            <dd className="text-fg-muted">
              {Number(job.usage.requests ?? 0)} backend request(s), {Number(job.usage.images ?? 0) + Number(job.usage.videos ?? 0)} file(s)
              {typeof job.usage.costUsd === "number" ? `, $${job.usage.costUsd.toFixed(4)} as LiteLLM charged` : ""}
              {job.attempts > 1 ? `, ${job.attempts} attempts` : ""}
            </dd>
          </div>
        </dl>
      </details>
    </div>
  );
}

function History({ posts, onOpen }: { posts: Post[]; onOpen: (id: string) => void }) {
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
      {jobs?.length === 0 && <Card><p className="text-sm text-fg-subtle">No generations yet. Create one, or use ✨ Generate in the post editor.</p></Card>}
      <ul className="space-y-2">
        {jobs?.map((j) => (
          <li key={j.id}>
            <button type="button" onClick={() => onOpen(j.id)} className="flex w-full min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface p-3 text-left hover:border-brand-400 sm:flex-row sm:items-center">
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
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
