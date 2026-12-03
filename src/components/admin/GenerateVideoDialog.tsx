"use client";

import { useState } from "react";
import { saveGeneratedAlt, sendUploadedVideo } from "@/app/admin/_actions/shared";
import { Alert, Button, Field, Input, Select, Spinner } from "@/components/ui/form";
import { parseVideoDuration } from "@/lib/seo/video-duration";
import { Dialog } from "./Dialog";
import { isActive, mediaApi, useCapabilities, useJob, type OutputView } from "./media-gen/client";
import { canSubmit, GenerationForm, initialValues, requestBody, type FormValues } from "./media-gen/GenerationForm";
import { JobProgress } from "./media-gen/JobProgress";
import { JobResults } from "./media-gen/JobResults";

export type GenerateVideoOptions = { enabled: boolean; reason?: string; destinations?: { id: string; label: string }[] };
/**
 * `embed`: `src` is an external player (::embed, playback options already in the address); otherwise a /media/… file
 * (::video). `seconds`: the length the clip was generated at, when the request named one (written as duration=, D-133).
 */
export type InsertedVideo = { src: string; ratio: string; caption: string; loop: boolean; embed: boolean; title: string; seconds?: number | null };

export function defaultVideoPrompt(title: string, hint: string): string {
  const parts = [`A short, looping explanatory animation for a technology article titled "${title.trim() || "Untitled"}".`, hint.trim() ? `It illustrates: ${hint.trim()}` : ""];
  return parts.filter(Boolean).join(" ");
}

const ratioOfSize = (o: OutputView, size: unknown) => {
  const m = /^(\d+)x(\d+)$/.exec(String(size ?? ""));
  const w = o.width ?? (m ? Number(m[1]) : 16);
  const h = o.height ?? (m ? Number(m[2]) : 9);
  return h > w ? "9:16" : "16:9";
};

/**
 * Generate a short video clip in the background, then Insert it. A clip takes a few minutes: the job keeps running if
 * the dialog is closed, and the finished clip is in the media library. When an admin switched on a streaming service,
 * the clip can be sent there and its player inserted instead.
 */
export function GenerateVideoDialog({
  open,
  onClose,
  onInsert,
  title,
  hint,
  context,
  options,
  postId,
}: {
  open: boolean;
  onClose: () => void;
  onInsert: (video: InsertedVideo) => void;
  title: string;
  /** What the clip should show: the selected text or the section being written. */
  hint: string;
  context: string;
  options: GenerateVideoOptions;
  postId?: string | null;
}) {
  const start = (): FormValues => initialValues({ kind: "video", purpose: "clip", prompt: defaultVideoPrompt(title, hint), review: false });
  const [values, setValues] = useState<FormValues>(start);
  const [jobId, setJobId] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [loop, setLoop] = useState(true);
  const destinations = options.destinations ?? [];
  const [destination, setDestination] = useState(destinations[0]?.id ?? "r2");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { caps, error: capsError } = useCapabilities(open);
  const { job, error: jobError, refresh } = useJob(open ? jobId : null);

  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setValues(start());
      setJobId(null);
      setDescription(null);
      setCaption("");
      setLoop(true);
      setError(null);
    }
  }

  const clip = job?.outputs.find((o) => o.status === "accepted" && o.src) ?? null;
  const text = description ?? String(clip?.metadata?.alt ?? "");

  async function generate() {
    if (!caps || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await mediaApi<{ job: { id: string } }>("/jobs", "POST", requestBody(values, caps, { postId, context }));
      setJobId(r.job.id);
      setDescription(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function insert() {
    if (!clip?.src || !clip.mediaId) return;
    setBusy(true);
    setError(null);
    const saved = await saveGeneratedAlt(clip.mediaId, text.trim());
    if (!saved.ok) {
      setBusy(false);
      setError(saved.error);
      return;
    }
    let src = clip.src;
    let embed = false;
    if (destination !== "r2") {
      const sent = await sendUploadedVideo(clip.mediaId, destination);
      if (!sent.ok) {
        setBusy(false);
        setError(sent.error);
        return;
      }
      src = sent.src;
      embed = true;
    }
    setBusy(false);
    const seconds = parseVideoDuration(`PT${Number(job?.request.seconds) || 0}S`);
    onInsert({ src, ratio: ratioOfSize(clip, job?.request.size), caption: caption.trim(), loop, embed, title: text.trim(), seconds });
  }

  const done = job && !isActive(job.status);
  const footer = (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
      <Button type="button" variant="ghost" onClick={onClose}>
        Close
      </Button>
      {jobId && done ? (
        <>
          <Button type="button" variant="secondary" onClick={() => setJobId(null)} disabled={busy}>
            Change the request
          </Button>
          {clip && (
            <Button type="button" className="col-span-2" onClick={insert} disabled={busy || !text.trim()}>
              {busy ? "Saving…" : "Insert video"}
            </Button>
          )}
        </>
      ) : (
        !jobId && (
          <Button type="button" onClick={generate} disabled={busy || !canSubmit(values, caps, false)}>
            {busy ? "Starting…" : "Generate"}
          </Button>
        )
      )}
    </div>
  );

  return (
    <Dialog open={open} onClose={onClose} title="Generate a video" size="md" footer={footer}>
      <div className="space-y-5">
        {(error || capsError || jobError) && <Alert>{error ?? capsError ?? jobError}</Alert>}
        {!jobId && !caps && !capsError && (
          <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
            <Spinner /> Asking LiteLLM what the video model offers…
          </p>
        )}
        {!jobId && caps && !caps.video.enabled && <Alert tone="info">{caps.video.reason}</Alert>}
        {!jobId && caps?.video.enabled && <GenerationForm values={values} onChange={setValues} caps={caps} disabled={busy} idPrefix="dlg-vid" fixedPurpose compact />}
        {jobId && job && <JobProgress job={job} onChanged={refresh} />}
        {job && <JobResults job={job} selected={clip?.id ?? null} onSelect={() => undefined} />}
        {clip && done && (
          <>
            <Field label="Description" htmlFor="gen-video-description" hint="What the video shows, for the media library and for readers who cannot play it. Required.">
              <Input id="gen-video-description" value={text} onChange={(e) => setDescription(e.target.value)} maxLength={300} required />
            </Field>
            <Field label="Caption (optional)" htmlFor="gen-video-caption">
              <Input id="gen-video-caption" value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={300} />
            </Field>
            {destinations.length > 1 && (
              <Field label="Play it from" htmlFor="gen-video-destination" hint="This site plays the file directly. A streaming service encodes it first, so its player can show “processing” for a minute after you insert it.">
                <Select id="gen-video-destination" value={destination} onChange={(e) => setDestination(e.target.value)} disabled={busy}>
                  {destinations.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} className="mt-1 h-4 w-4" />
              <span>
                <span className="font-medium">Play as a silent loop (like a GIF)</span>
                <span className="block text-fg-subtle">Starts by itself, muted, and repeats. Untick for a normal player with controls and sound.</span>
              </span>
            </label>
          </>
        )}
      </div>
    </Dialog>
  );
}
