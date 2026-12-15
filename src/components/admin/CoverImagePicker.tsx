"use client";

import { useState, type KeyboardEvent, type MouseEvent } from "react";
import type { FeaturedImage } from "@/db/schema";
import { Alert, Button, Field, Input } from "@/components/ui/form";
import { defaultPrompt, simpleRequest } from "@/lib/media-gen/simple";
import { mediaApi } from "./media-gen/client";
import type { GenerateOptions } from "./media-gen/generate-options";
import { MediaJobCard } from "./media-gen/MediaJobCard";
import { MediaPicker } from "./MediaPicker";

const clamp = (n: number) => Math.round(Math.min(Math.max(n, 0), 100));

/**
 * Choose, generate, replace or remove a post's cover image. Alt text is required and editable.
 * Clicking the preview sets the focal point that card crops keep in view.
 *
 * Generate featured image (D-147) is one click: a background job of the Image generation flow, through LiteLLM, from
 * the title, summary, category and tags (lib/media-gen/simple.ts), one 16:9 image. Its status card shows the stages,
 * then the image with its alt text: Use as cover (only then does the cover change, and the post when it is saved),
 * Regenerate or Dismiss. An existing cover is never replaced without that approval.
 */
export function CoverImagePicker({
  value,
  onChange,
  context,
  generate,
  label = "Cover image",
}: {
  label?: string;
  value: FeaturedImage | null;
  onChange: (v: FeaturedImage | null) => void;
  context: string;
  generate?: GenerateOptions & { title: string; summary: string };
}) {
  const [open, setOpen] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const focalX = value?.focalX ?? 50;
  const focalY = value?.focalY ?? 50;

  function setFocal(e: MouseEvent<HTMLButtonElement>) {
    if (!value) return;
    const r = e.currentTarget.getBoundingClientRect();
    onChange({ ...value, focalX: clamp(((e.clientX - r.left) / r.width) * 100), focalY: clamp(((e.clientY - r.top) / r.height) * 100) });
  }
  function nudgeFocal(e: KeyboardEvent<HTMLButtonElement>) {
    if (!value) return;
    const step = e.shiftKey ? 10 : 2;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    onChange({ ...value, focalX: clamp(focalX + d[0]!), focalY: clamp(focalY + d[1]!) });
  }

  async function generateCover() {
    if (!generate) return;
    setStarting(true);
    setStartError(null);
    try {
      const body = simpleRequest(defaultPrompt(generate.title, generate.summary, generate.topics ?? []), null, { purpose: "featured", postId: generate.postId, pageSlug: generate.pageSlug, context });
      const r = await mediaApi<{ job: { id: string } }>("/jobs", "POST", body);
      setJobId(r.job.id);
    } catch (e) {
      setStartError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  // Always available, with or without a current image: a new result replaces the cover only once it is approved.
  const noTitle = Boolean(generate && !generate.title.trim());
  const generateButton = generate && !jobId && (
    <div className="space-y-1">
      <Button type="button" variant={value ? "secondary" : "primary"} className="w-full" onClick={generateCover} loading={starting} disabled={!generate.enabled || noTitle} title={generate.enabled ? (noTitle ? "Write the title first" : "One 16:9 image from the title and summary, in the background") : generate.reason}>
        ✨ Generate featured image
      </Button>
      {!generate.enabled && generate.reason && <p className="text-xs text-fg-subtle">{generate.reason}</p>}
      {generate.enabled && noTitle && <p className="text-xs text-fg-subtle">Write the title first: the image is made from it.</p>}
      {startError && <Alert>{startError}</Alert>}
    </div>
  );
  const jobCard = jobId && (
    <MediaJobCard
      jobId={jobId}
      acceptLabel="Use as cover"
      target="featured"
      replacing={Boolean(value)}
      onAccept={(image) => {
        onChange(image);
        setJobId(null);
      }}
      onDismiss={() => setJobId(null)}
      onReplaced={setJobId}
    />
  );

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-fg">{label}</p>
      {value && generateButton}
      {value && jobCard}
      {value ? (
        <div className="overflow-hidden rounded-xl border border-line">
          <button
            type="button"
            onClick={setFocal}
            onKeyDown={nudgeFocal}
            className="relative block w-full cursor-crosshair"
            aria-label={`Focal point ${focalX}% across, ${focalY}% down. Click the image or use the arrow keys to move it.`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- editor preview */}
            <img src={value.src} alt={value.alt} loading="lazy" decoding="async" className="aspect-[16/9] w-full object-cover" style={{ objectPosition: `${focalX}% ${focalY}%` }} />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_2px_rgba(0,0,0,0.5)]"
              style={{ left: `${focalX}%`, top: `${focalY}%` }}
            />
          </button>
          <div className="space-y-3 p-3">
            <p className="text-xs text-fg-subtle">Click the image to set the focal point kept in view when cards crop it.</p>
            <Field label="Alt text" htmlFor="cover-alt">
              <Input id="cover-alt" value={value.alt} onChange={(e) => onChange({ ...value, alt: e.target.value })} required />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
                Change
              </Button>
              <Button type="button" variant="ghost" onClick={() => onChange(null)}>
                Remove
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="flex aspect-[16/9] w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line-strong p-3 text-center text-sm text-fg-subtle transition-colors hover:border-brand-400 hover:text-brand-700"
          >
            <span className="text-2xl" aria-hidden="true">
              ＋
            </span>
            Select or upload a cover image
            <span className="text-xs">Shown on cards, at the top of the post and when shared.</span>
          </button>
          {generateButton}
          {jobCard}
        </div>
      )}
      <MediaPicker
        open={open}
        onClose={() => setOpen(false)}
        title="Choose a cover image"
        context={context}
        onSelect={(item) => {
          onChange({ src: item.src, alt: value?.alt || item.alt, width: item.width, height: item.height });
          setOpen(false);
        }}
      />
    </div>
  );
}
