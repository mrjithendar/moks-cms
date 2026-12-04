"use client";

import { useState } from "react";
import { MediaPicker } from "@/components/admin/MediaPicker";
import { Button, Field, Input, Select, Textarea } from "@/components/ui/form";
import { nearestSize, PURPOSES } from "@/lib/media-gen/catalog";
import type { MediaCapabilities } from "./client";
import { withEnhancement, type ArticleRef } from "./enhancement";

export type FormValues = {
  kind: "image" | "video";
  purpose: string;
  preset: string;
  source: "prompt" | "title" | "summary" | "content";
  prompt: string;
  size: string;
  count: number;
  quality: string;
  outputFormat: string;
  transparent: boolean;
  seconds: string;
  reference: { id: string; src: string } | null;
  mode: "crew" | "direct";
  review: boolean;
  /** "Improve my prompt with AI": false sends the prompt as written, still through the Visual crew's flow. */
  enhance: boolean;
  composition: string;
  lighting: string;
  camera: string;
  setting: string;
  palette: string;
  avoid: string;
};

export function initialValues(over: Partial<FormValues> = {}): FormValues {
  return {
    kind: "image",
    purpose: "featured",
    preset: "",
    source: "prompt",
    prompt: "",
    size: "",
    count: 1,
    quality: "",
    outputFormat: "",
    transparent: false,
    seconds: "",
    reference: null,
    mode: "crew",
    review: true,
    enhance: true,
    composition: "",
    lighting: "",
    camera: "",
    setting: "",
    palette: "",
    avoid: "",
    ...over,
  };
}

/** The request body for POST /api/admin/media-gen/jobs: only what the model offers is sent. */
export function requestBody(v: FormValues, caps: MediaCapabilities, extra: { postId?: string | null; pageSlug?: string | null; context?: string; title?: string } = {}) {
  const c = v.kind === "image" ? caps.image.controls : caps.video.controls;
  if (!c) throw new Error((v.kind === "image" ? caps.image.reason : caps.video.reason) ?? "Not available.");
  const img = v.kind === "image" ? caps.image.controls : null;
  const purpose = PURPOSES.find((p) => p.id === v.purpose);
  const size = c.sizes.includes(v.size) ? v.size : nearestSize(c.sizes, purpose?.aspect ?? 16 / 9);
  return {
    kind: v.kind,
    purpose: v.purpose,
    preset: v.preset || undefined,
    source: extra.postId ? v.source : "prompt",
    prompt: v.prompt.trim(),
    size,
    count: v.kind === "image" ? v.count : 1,
    quality: img?.quality.includes(v.quality) ? v.quality : undefined,
    outputFormat: img?.outputFormat.includes(v.outputFormat) ? v.outputFormat : undefined,
    transparent: img?.background && v.transparent ? true : undefined,
    seconds: caps.video.controls?.seconds.includes(v.seconds) && v.kind === "video" ? v.seconds : undefined,
    referenceMediaId: c.reference && v.reference ? v.reference.id : undefined,
    mode: v.mode,
    review: v.review,
    enhance: v.enhance,
    composition: v.composition || undefined,
    lighting: v.lighting || undefined,
    camera: v.camera || undefined,
    setting: v.setting || undefined,
    palette: v.palette || undefined,
    avoid: v.avoid || undefined,
    postId: extra.postId || undefined,
    // A job is for a post or a page (D-143), never both.
    pageSlug: extra.postId ? undefined : extra.pageSlug || undefined,
    context: extra.context,
    title: extra.title,
  };
}

const SOURCE_LABEL = { prompt: "My own description", title: "The article's title", summary: "Its title and summary", content: "The whole article" } as const;

/**
 * Change what the image is for. The size follows the new purpose's shape; the style follows its default look unless
 * the person had chosen a style of their own (a style that is not the old purpose's default is kept). Before this a
 * cover's Explainer look, with its labels, stayed selected for an architecture illustration or a thumbnail.
 */
export function withPurpose(v: FormValues, purposeId: string): FormValues {
  const before = PURPOSES.find((p) => p.id === v.purpose)?.preset ?? "";
  const after = PURPOSES.find((p) => p.id === purposeId)?.preset ?? "";
  return { ...v, purpose: purposeId, size: "", preset: v.preset === before ? after : v.preset };
}

/**
 * The request: what the image is for, where it starts from, the look and the options this model offers. Controls the
 * model does not offer are not shown.
 */
export function GenerationForm({
  values,
  onChange,
  caps,
  article,
  disabled,
  idPrefix = "gen",
  fixedPurpose,
  compact,
}: {
  values: FormValues;
  onChange: (v: FormValues) => void;
  caps: MediaCapabilities;
  /** When generating for a saved article: offers the article as the starting point (its summary fills the prompt when
   * the prompt is used as written). */
  article?: ArticleRef | null;
  disabled?: boolean;
  idPrefix?: string;
  /** Hide the type selector (the editor dialogs have their own context). */
  fixedPurpose?: boolean;
  compact?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) => onChange({ ...values, [k]: val });
  const kc = values.kind === "image" ? caps.image : caps.video;
  const img = values.kind === "image" ? caps.image.controls : null;
  const vid = values.kind === "video" ? caps.video.controls : null;
  const controls = kc.controls;
  const purposes = caps.purposes.filter((p) => p.kinds.includes(values.kind));
  const purpose = purposes.find((p) => p.id === values.purpose) ?? purposes[0];
  const preset = caps.presets.find((p) => p.id === values.preset);
  const size = controls?.sizes.includes(values.size) ? values.size : controls ? nearestSize(controls.sizes, purpose?.aspect ?? 16 / 9) : "";
  const id = (s: string) => `${idPrefix}-${s}`;
  const fromArticle = Boolean(article) && values.source !== "prompt";
  const enhance = values.enhance;

  return (
    <div className="space-y-4">
      {/* Prompt enhancement first: it decides what the prompt box below means (owner request 2026-12-01). */}
      <div className="space-y-1 rounded-xl border border-line px-4 py-3">
        <label className="flex min-h-11 items-start gap-3 text-sm">
          <input type="checkbox" role="switch" aria-checked={enhance} className="mt-1 h-4 w-4" checked={enhance} disabled={disabled} onChange={(e) => onChange(withEnhancement(values, e.target.checked, article))} />
          <span>
            <span className="font-medium">Improve my prompt with AI</span>
            <span className="block text-fg-subtle">
              {enhance
                ? "On: the Visual crew plans the picture from your request (and the article) and writes the prompt for the image model."
                : "Off: the image model gets the prompt below exactly as written, plus the style and the options you choose."}{" "}
              Either way it runs as a CrewAI flow (in the CrewAI console), and the title, alt text and tags are written from the finished image.
            </span>
          </span>
        </label>
        {values.mode === "crew" && values.kind === "image" && (
          <label className="flex min-h-11 items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={values.review} disabled={disabled} onChange={(e) => set("review", e.target.checked)} />
            <span>
              <span className="font-medium">{enhance ? "Check each image against the brief" : "Check each image against your prompt"}</span>
              <span className="block text-fg-subtle">A reviewer looks for missing elements and artefacts; turned-down images are not kept{caps.limits.maxAttempts > 1 ? " and are generated again" : ""}.</span>
            </span>
          </label>
        )}
      </div>
      {!fixedPurpose && (
        <Field label="What is it for?" htmlFor={id("purpose")} hint={purpose?.description}>
          <Select id={id("purpose")} value={purpose?.id ?? "custom"} disabled={disabled} onChange={(e) => onChange(withPurpose(values, e.target.value))}>
            {purposes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {article && enhance && (
        <Field label="Start from" htmlFor={id("source")} hint={values.source === "prompt" ? undefined : "The last saved version of the article is used."}>
          <Select id={id("source")} value={values.source} disabled={disabled} onChange={(e) => set("source", e.target.value as FormValues["source"])}>
            {(Object.keys(SOURCE_LABEL) as (keyof typeof SOURCE_LABEL)[]).map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABEL[s]}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field
        label={fromArticle ? "Anything to add? (optional)" : enhance ? "Prompt" : "Prompt, sent as written"}
        htmlFor={id("prompt")}
        hint={
          fromArticle
            ? "The subject comes from the article; add a mood, a subject to include or leave out."
            : enhance
              ? "Describe the subject and what it should feel like. Image models cannot write reliable text."
              : "Exactly what the image model gets (plus the style and options you choose). Edit it freely."
        }
      >
        <Textarea id={id("prompt")} rows={compact ? 4 : 6} value={values.prompt} maxLength={4000} disabled={disabled} onChange={(e) => set("prompt", e.target.value)} data-autofocus />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Style" htmlFor={id("preset")} hint={preset?.description ?? (purpose?.preset ? `Without a choice, the crew starts from “${caps.presets.find((p) => p.id === purpose.preset)?.label ?? purpose.preset}”.` : undefined)}>
          <Select id={id("preset")} value={values.preset} disabled={disabled} onChange={(e) => set("preset", e.target.value)}>
            <option value="">No style preset</option>
            {caps.presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
        {controls && (
          <Field label="Shape and size" htmlFor={id("size")}>
            <Select id={id("size")} value={size} disabled={disabled} onChange={(e) => set("size", e.target.value)}>
              {controls.aspects.map((a) => (
                <option key={a.size} value={a.size}>
                  {a.label} ({a.size})
                </option>
              ))}
            </Select>
          </Field>
        )}
        {img && img.maxCount > 1 && (
          <Field label="Number of images" htmlFor={id("count")} hint="One by default; more gives you alternatives to choose from (each one costs).">
            <Select id={id("count")} value={String(values.count)} disabled={disabled} onChange={(e) => set("count", Number(e.target.value))}>
              {Array.from({ length: img.maxCount }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {img && img.quality.length > 0 && (
          <Field label="Quality" htmlFor={id("quality")}>
            <Select id={id("quality")} value={values.quality} disabled={disabled} onChange={(e) => set("quality", e.target.value)}>
              <option value="">Model default</option>
              {img.quality.map((q) => (
                <option key={q} value={q}>
                  {q}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {img && img.outputFormat.length > 0 && (
          <Field label="File format" htmlFor={id("format")}>
            <Select id={id("format")} value={values.outputFormat} disabled={disabled} onChange={(e) => set("outputFormat", e.target.value)}>
              <option value="">Model default</option>
              {img.outputFormat.map((f) => (
                <option key={f} value={f}>
                  {f.toUpperCase()}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {vid && vid.seconds.length > 0 && (
          <Field label="Length" htmlFor={id("seconds")}>
            <Select id={id("seconds")} value={values.seconds} disabled={disabled} onChange={(e) => set("seconds", e.target.value)}>
              <option value="">Model default</option>
              {vid.seconds.map((s) => (
                <option key={s} value={s}>
                  {s} seconds
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      {img?.background && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4" checked={values.transparent} disabled={disabled} onChange={(e) => set("transparent", e.target.checked)} />
          Transparent background (PNG or WebP)
        </label>
      )}
      {controls?.reference && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-fg">Reference image (optional)</p>
          <p className="text-xs text-fg-subtle">{values.kind === "video" ? "The clip starts from this image." : "Make a variation of it, change its background or style, or use it as a guide: say which in the prompt."}</p>
          <div className="flex flex-wrap items-center gap-3">
            {values.reference && (
              // eslint-disable-next-line @next/next/no-img-element -- admin thumbnail
              <img src={values.reference.src} alt="Reference" className="h-16 w-16 rounded-lg border border-line object-cover" />
            )}
            <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => setPicking(true)}>
              {values.reference ? "Change" : "Choose from the media library"}
            </Button>
            {values.reference && (
              <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => set("reference", null)}>
                Remove
              </Button>
            )}
          </div>
          <MediaPicker open={picking} onClose={() => setPicking(false)} title="Choose a reference image" context="library" onSelect={(item) => { set("reference", { id: item.src.split("/")[2] ?? "", src: item.src }); setPicking(false); }} />
        </div>
      )}
      <details className="rounded-xl border border-line px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium">Composition, light, camera and colours</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {(
            [
              ["composition", "Composition", "e.g. centred, room on the left"],
              ["lighting", "Lighting", "e.g. soft morning light"],
              ["camera", "Camera perspective", "e.g. top-down, wide angle"],
              ["setting", "Background", "e.g. plain dark backdrop"],
              ["palette", "Colour palette", "e.g. deep blue and amber"],
              ["avoid", "Leave out", "e.g. clutter, purple"],
            ] as const
          ).map(([k, label, ph]) => (
            <Field key={k} label={label} htmlFor={id(k)}>
              <Input id={id(k)} value={values[k]} maxLength={200} placeholder={ph} disabled={disabled} onChange={(e) => set(k, e.target.value)} />
            </Field>
          ))}
        </div>
      </details>
      {kc.model && <p className="text-xs text-fg-subtle">Model: {kc.alias} → {kc.model} (set in LiteLLM)</p>}
    </div>
  );
}

export function canSubmit(v: FormValues, caps: MediaCapabilities | null, hasArticle: boolean): boolean {
  if (!caps) return false;
  const kc = v.kind === "image" ? caps.image : caps.video;
  if (!kc.enabled) return false;
  return (hasArticle && v.source !== "prompt") || v.prompt.trim().length >= 10;
}
