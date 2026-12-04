"use client";

import { useState } from "react";
import { saveGeneratedAlt } from "@/app/admin/_actions/shared";
import { Alert, Button, Field, Input, Spinner } from "@/components/ui/form";
import type { FeaturedImage } from "@/db/schema";
import { Dialog } from "./Dialog";
import { mediaApi, useCapabilities, useJob, isActive, type OutputView } from "./media-gen/client";
import { purposeById } from "@/lib/media-gen/catalog";
import { rememberEnhancement, rememberedEnhancement, withEnhancement } from "./media-gen/enhancement";
import { canSubmit, GenerationForm, initialValues, requestBody, type FormValues } from "./media-gen/GenerationForm";
import { JobProgress } from "./media-gen/JobProgress";
import { JobResults } from "./media-gen/JobResults";

export type GenerateOptions = {
  enabled: boolean;
  reason?: string;
  /** The saved post being edited: generation can then start from the article. */
  postId?: string | null;
  /** The saved static page being edited (D-143): the job is linked to it and the crew reads its text. */
  pageSlug?: string | null;
  /** The article's section headings (sectionHeadings): in the prompt when it is used as written. */
  sections?: string[];
  /** "Generate video" (GenerateVideoDialog); absent on surfaces that only take images. */
  video?: { enabled: boolean; reason?: string; destinations?: { id: string; label: string }[] };
  /**
   * Infographics (GenerateInfographicDialog, D-141): drawn by the site, so they need media storage only; `draft` says
   * whether a text model can draft the content (LiteLLM configured). Absent: not offered.
   */
  infographic?: { enabled: boolean; reason?: string; draft: boolean };
  /** The article's or page's current Markdown, for drafting an infographic from it. */
  body?: string;
};

/**
 * The prompt a cover starts from when it cannot start from a saved article (a page, or a post not saved yet): its
 * title, summary and `##` section headings, so the model names what the content covers instead of guessing.
 */
export function defaultPrompt(title: string, summary: string, sections: string[] = []): string {
  const heads = sections.filter(Boolean);
  const parts = [`A cover illustration for a technology article titled "${title.trim() || "Untitled"}".`, summary.trim(), heads.length ? `Its sections: ${heads.join("; ")}.` : ""];
  return parts.filter(Boolean).join(" ");
}

/** Prompt for an image inside the article: about the text being illustrated, not the whole post. */
export function inlinePrompt(title: string, hint: string): string {
  const parts = [`An illustration for a section of a technology article titled "${title.trim() || "Untitled"}".`, hint.trim() ? `The section is about: ${hint.trim()}` : ""];
  return parts.filter(Boolean).join(" ");
}

/**
 * Generate images in the background, choose one, then Use as cover / Insert. The job keeps running if the dialog is
 * closed; every image it keeps is in the media library. The post changes only when the author saves it.
 */
export function GenerateImageDialog({
  open,
  onClose,
  onAccept,
  title,
  summary,
  context,
  options,
  replacing,
  acceptLabel = "Use as cover",
  hint,
  purpose,
}: {
  open: boolean;
  onClose: () => void;
  onAccept: (image: FeaturedImage) => void;
  title: string;
  summary: string;
  context: string;
  options: GenerateOptions;
  replacing: boolean;
  /** Label of the button that keeps the image ("Use as cover", "Insert image"…). */
  acceptLabel?: string;
  /** In-article images: the selected text or section to illustrate. Set (even empty) to use the in-article prompt. */
  hint?: string;
  /** The image type to start with (an image plan's suggestion, D-143); default: a cover, or an illustration with a hint. */
  purpose?: string;
}) {
  const fromArticle = hint === undefined && Boolean(options.postId);
  const purposeId = purpose ?? (hint === undefined ? "featured" : "illustration");
  const article = options.postId ? { title, summary, sections: options.sections } : null;
  // "Improve my prompt with AI" starts as the person last left it in this browser (on by default).
  const start = (): FormValues =>
    withEnhancement(
      initialValues({
        purpose: purposeId,
        // The purpose's look is chosen visibly, so it also applies when the prompt is used as written (Explainer for covers).
        preset: purposeById(purposeId).preset ?? "",
        source: fromArticle ? "summary" : "prompt",
        prompt: hint === undefined ? (fromArticle ? "" : defaultPrompt(title, summary, options.sections)) : inlinePrompt(title, hint),
        // One image unless the person asks for more ("Number of images"; owner request 2026-12-01).
      }),
      rememberedEnhancement(),
      article,
    );
  const [values, setValues] = useState<FormValues>(start);
  const change = (v: FormValues) => {
    if (v.enhance !== values.enhance) rememberEnhancement(v.enhance);
    setValues(v);
  };
  const [jobId, setJobId] = useState<string | null>(null);
  const [choice, setChoice] = useState<{ id: string; alt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { caps, error: capsError } = useCapabilities(open);
  const { job, error: jobError, refresh } = useJob(open ? jobId : null);

  // Each time the dialog opens, start from the article's current title and summary.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setValues(start());
      setJobId(null);
      setChoice(null);
      setError(null);
    }
  }

  const kept = job?.outputs.filter((o) => o.status === "accepted" && o.src) ?? [];
  const selected: OutputView | null = kept.find((o) => o.id === choice?.id) ?? kept[0] ?? null;
  const alt = choice && selected && choice.id === selected.id ? choice.alt : String(selected?.metadata?.alt ?? "");

  async function generate() {
    if (!caps || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await mediaApi<{ job: { id: string }; existing: boolean }>("/jobs", "POST", requestBody(values, caps, { postId: options.postId, pageSlug: options.pageSlug, context }));
      setJobId(r.job.id);
      setChoice(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    if (!selected?.src || !selected.mediaId || !selected.width || !selected.height) return;
    setBusy(true);
    setError(null);
    const text = alt.trim();
    if (text !== String(selected.metadata?.alt ?? "")) {
      const r = await saveGeneratedAlt(selected.mediaId, text);
      if (!r.ok) {
        setBusy(false);
        setError(r.error);
        return;
      }
    }
    setBusy(false);
    onAccept({ src: selected.src, alt: text, width: selected.width, height: selected.height });
  }

  const running = Boolean(jobId) && (!job || isActive(job.status));
  const done = job && !isActive(job.status);
  const footer = (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
      <Button type="button" variant="ghost" className={jobId && done ? "max-sm:hidden" : ""} onClick={onClose}>
        Close
      </Button>
      {jobId && done ? (
        <>
          <Button type="button" variant="secondary" onClick={() => setJobId(null)} disabled={busy}>
            Change the request
          </Button>
          <Button type="button" variant="secondary" onClick={generate} disabled={busy || !caps}>
            Generate again
          </Button>
          {selected && (
            <Button type="button" className="col-span-2" onClick={accept} disabled={busy || !alt.trim()}>
              {busy ? "Saving…" : acceptLabel}
            </Button>
          )}
        </>
      ) : (
        !jobId && (
          <Button type="button" onClick={generate} disabled={busy || !canSubmit(values, caps, Boolean(options.postId))}>
            {busy ? "Starting…" : "Generate"}
          </Button>
        )
      )}
    </div>
  );

  return (
    <Dialog open={open} onClose={onClose} title="Generate an image" size="lg" footer={footer}>
      <div className="space-y-5">
        {(error || capsError || jobError) && <Alert>{error ?? capsError ?? jobError}</Alert>}
        {!jobId && !caps && !capsError && (
          <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
            <Spinner /> Asking LiteLLM what the image model offers…
          </p>
        )}
        {!jobId && caps && !caps.image.enabled && <Alert tone="info">{caps.image.reason}</Alert>}
        {!jobId && caps?.image.enabled && (
          <GenerationForm values={values} onChange={change} caps={caps} article={article} disabled={busy} idPrefix="dlg-img" fixedPurpose={false} compact />
        )}
        {jobId && job && <JobProgress job={job} onChanged={refresh} />}
        {running && !job && (
          <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
            <Spinner /> Starting…
          </p>
        )}
        {job && <JobResults job={job} selected={selected?.id ?? null} onSelect={(o) => setChoice({ id: o.id, alt: String(o.metadata?.alt ?? "") })} />}
        {selected && done && (
          <>
            <Field label="Alt text" htmlFor="gen-alt" hint={selected.metadata?.alt ? "Written from the finished image. Check it describes what you see." : "Describe what the image shows, for screen readers and search. Required."}>
              <Input id="gen-alt" value={alt} onChange={(e) => setChoice({ id: selected.id, alt: e.target.value })} maxLength={300} required />
            </Field>
            {replacing && <Alert tone="info">“{acceptLabel}” replaces the current image in the editor; the old one stays in the media library. The post changes only when you save it.</Alert>}
          </>
        )}
      </div>
    </Dialog>
  );
}
