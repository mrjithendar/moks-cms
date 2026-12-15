"use client";

import Link from "@/components/admin/AdminLink";
import { useCallback, useEffect, useRef, useState } from "react";
import { isActive, mediaApi, useCapabilities, useJob, type JobView, type OutputView } from "@/components/admin/media-gen/client";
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

/**
 * Media → Generate (D-112): the request form and the job it made. Since D-319 the job history is a page of its own
 * (Media → Generation history, ./history), whose jobs open here (`?job=`); there are no Create / History tabs.
 */
export function Workspace({ posts, initialJobId, initialPostId, reuse }: { posts: Post[]; initialJobId: string | null; initialPostId: string | null; reuse: JobView | null }) {
  const { caps, error: capsError, reload } = useCapabilities(true);
  const [values, setValues] = useState<FormValues>(() => (reuse ? valuesFrom(reuse) : initialValues({ source: initialPostId ? "summary" : "prompt" })));
  const [postId, setPostId] = useState<string>(initialPostId ?? "");
  const [jobId, setJobId] = useState<string | null>(initialJobId);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { job, error: jobError, refresh } = useJob(jobId);
  const post = posts.find((p) => p.id === postId) ?? null;
  // After Generate, the job panel is under the long form on a phone: scroll it into view (UI plan phase 5, D-336).
  const result = useRef<HTMLDivElement>(null);
  const [reveal, setReveal] = useState(0);
  useEffect(() => {
    if (!reveal || !result.current) return;
    if (window.matchMedia("(min-width: 1024px)").matches) return; // side by side: already in view
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    result.current.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
    result.current.focus({ preventScroll: true });
  }, [reveal]);

  const open = useCallback((id: string) => {
    setJobId(id);
    setSelected(null);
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
      setReveal((n) => n + 1);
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
      <div ref={result} tabIndex={-1} role="region" aria-label="Result" className="min-w-0 outline-none">
      <Card className="min-w-0">
        {!jobId ? (
          <p className="text-sm text-fg-subtle">
            The job appears here. Generation runs in the background: you can leave this page and find it in{" "}
            <Link href="/admin/media/generate/history" className="link">
              Generation history
            </Link>
            .
          </p>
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
            {String(chosen.metadata?.alt ?? "") || <span className="text-warning">none yet: write it in the media library</span>}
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
