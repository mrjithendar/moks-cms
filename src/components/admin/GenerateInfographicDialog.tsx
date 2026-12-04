"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Button, Field, Input, Select, Textarea } from "@/components/ui/form";
import type { FeaturedImage } from "@/db/schema";
import { altFor, blankSpec, LAYOUTS, layoutOf, LIMITS, SHAPES, specProblems, THEMES, type Dropped, type InfographicSpec, type Item, type LayoutId, type ShapeId, type ThemeId } from "@/lib/infographics/spec";
import { Dialog } from "./Dialog";
import { isActive, mediaApi, useJob, type JobView } from "./media-gen/client";

/** What each item field is called in each layout (spec.ts, Item). */
const FIELD_NAMES: Record<LayoutId, { label: string; value: string | null; detail: string }> = {
  stats: { label: "What it measures", value: "Figure", detail: "Context (optional)" },
  process: { label: "Step", value: "Tag (optional)", detail: "What happens (optional)" },
  comparison: { label: "Criterion", value: "First option", detail: "Second option" },
  timeline: { label: "Date or version", value: "Tag (optional)", detail: "What happened" },
  checklist: { label: "Point", value: null, detail: "Why (optional)" },
  architecture: { label: "Stage or group", value: "Components, separated by commas", detail: "What it does or passes on (optional)" },
};

/** The draft: the crew job's `brief` once it completes (D-142), or the direct call's answer (D-141). */
type DraftAnswer = { spec: InfographicSpec; dropped: Dropped[]; warnings: string[] };
type DraftRequestAnswer = { mode: "crew"; job: JobView } | ({ mode: "direct" } & DraftAnswer);

/**
 * Make an infographic for the article or page being edited (D-141): draft its content from the text with AI (or start
 * blank), edit every word, preview it, then keep it in the media library and insert it (or use it as the cover). The
 * site draws it, so its words and numbers are exactly what is in the form. With the SEO agent the Visual crew drafts it
 * as a run of the Image generation flow, which this dialog follows (D-142).
 */
export function GenerateInfographicDialog({
  open,
  onClose,
  onAccept,
  title,
  summary,
  body,
  hint,
  context,
  canDraft,
  defaultShape = "landscape",
  defaultLayout = "auto",
  acceptLabel = "Insert infographic",
  autoDraft = false,
}: {
  open: boolean;
  onClose: () => void;
  onAccept: (image: FeaturedImage) => void;
  title: string;
  summary: string;
  body: string;
  /** The selected text or the section the cursor is in: the draft's focus. */
  hint?: string;
  context: string;
  /** The content can be drafted: by the Visual crew (SEO agent) or the web app's LiteLLM key. */
  canDraft: boolean;
  defaultShape?: ShapeId;
  /** The layout to start with (an image plan's suggestion, D-143); "auto" lets the draft choose. */
  defaultLayout?: LayoutId | "auto";
  acceptLabel?: string;
  /** Draft from the text as soon as the dialog opens (the editor's "✨ AI image → Infographic", D-147). */
  autoDraft?: boolean;
}) {
  const [layout, setLayout] = useState<LayoutId | "auto">(defaultLayout);
  const [shape, setShape] = useState<ShapeId>(defaultShape);
  const [theme, setTheme] = useState<ThemeId>("light");
  const [focus, setFocus] = useState(hint ?? "");
  const [spec, setSpec] = useState<InfographicSpec | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [alt, setAlt] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; key: string } | null>(null);
  const [busy, setBusy] = useState<"draft" | "preview" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The crew's draft job, followed until it ends (closing the dialog leaves it to finish in the background).
  const [jobId, setJobId] = useState<string | null>(null);
  const { job, error: pollError } = useJob(jobId);

  // Each time the dialog opens, start again from the article as it is now.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setSpec(null);
      setNotes([]);
      setAlt(null);
      setError(null);
      setFocus(hint ?? "");
      setShape(defaultShape);
      setLayout(defaultLayout);
      setPreview(null);
      setJobId(null);
      setBusy(null);
    }
  }
  if (jobId && job?.id === jobId && !isActive(job.status)) {
    setJobId(null);
    setBusy(null);
    const answer = job.brief as DraftAnswer | null;
    if (job.status === "completed" && answer?.spec) apply(answer);
    else setError(job.errorMessage || (job.status === "cancelled" ? "The draft was cancelled." : "The Visual crew could not draft the infographic. Try again, or start blank."));
  }
  useEffect(() => () => (preview ? URL.revokeObjectURL(preview.url) : undefined), [preview]);

  const full: InfographicSpec | null = spec ? { ...spec, shape, theme } : null;
  const key = full ? JSON.stringify(full) : "";
  const check = full ? specProblems(full) : null;
  const altText = alt ?? (full ? altFor(full) : "");

  function apply(r: DraftAnswer) {
    setSpec(r.spec.items.length ? r.spec : { ...r.spec, items: blankSpec(r.spec.layout, "").items });
    setAlt(null);
    setNotes([
      ...(r.warnings ?? []),
      ...(r.dropped ?? []).map((d) => `Left out “${d.item.label || d.item.value}”: ${d.figures.join(", ")} ${d.figures.length > 1 ? "are" : "is"} not in the article.`),
      ...(r.spec.items.length ? [] : ["No item could be kept from the draft: fill them in yourself."]),
    ]);
  }

  async function draft() {
    setBusy("draft");
    setError(null);
    try {
      const r = await mediaApi<DraftRequestAnswer>("/infographics/draft", "POST", { title, summary, body, focus, layout, shape, theme });
      if (r.mode === "crew") {
        setJobId(r.job.id); // busy until the job ends
        return;
      }
      apply(r);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(null);
  }

  // One click from the editor (D-147): the draft starts when the dialog opens; the author then edits every word.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  });
  const autoKey = open && autoDraft && canDraft ? "auto" : "";
  useEffect(() => {
    if (autoKey) void draftRef.current();
  }, [autoKey]);

  async function cancelDraft() {
    if (!jobId) return;
    try {
      await mediaApi(`/jobs/${jobId}/cancel`, "POST", {});
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function startBlank() {
    setSpec(blankSpec(layout === "auto" ? "checklist" : layout, title, { shape, theme, source: title }));
    setNotes([]);
    setAlt(null);
  }

  async function showPreview() {
    if (!full) return;
    setBusy("preview");
    setError(null);
    try {
      const res = await fetch("/api/admin/media-gen/infographics/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spec: full }), cache: "no-store" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
        throw new Error([data.error ?? `Preview failed (${res.status}).`, ...(data.issues ?? [])].join(" "));
      }
      setPreview({ url: URL.createObjectURL(await res.blob()), key });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!full) return;
    setBusy("save");
    setError(null);
    try {
      const r = await mediaApi<{ src: string; width: number; height: number; alt: string }>("/infographics", "POST", { spec: full, alt: altText, context });
      onAccept({ src: r.src, alt: r.alt, width: r.width, height: r.height });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const set = (patch: Partial<InfographicSpec>) => spec && setSpec({ ...spec, ...patch });
  const setItem = (k: number, patch: Partial<Item>) => spec && setSpec({ ...spec, items: spec.items.map((i, n) => (n === k ? { ...i, ...patch } : i)) });
  const names = spec ? FIELD_NAMES[spec.layout] : null;
  const max = spec ? layoutOf(spec.layout).max : 0;

  const footer = (
    <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
      <Button type="button" variant="ghost" onClick={onClose}>
        Close
      </Button>
      {spec && (
        <>
          <Button type="button" variant="secondary" onClick={showPreview} loading={busy === "preview"} disabled={Boolean(busy) || !check?.spec}>
            Preview
          </Button>
          <Button type="button" className="col-span-2" onClick={save} loading={busy === "save"} disabled={Boolean(busy) || !check?.spec || !altText.trim()}>
            {acceptLabel}
          </Button>
        </>
      )}
    </div>
  );

  return (
    <Dialog open={open} onClose={onClose} title="Make an infographic" size="lg" footer={footer}>
      <div className="space-y-5">
        <p className="text-sm text-fg-muted">The site draws the infographic from the words below, so every label and number is exactly as you write it. Nothing is invented by an image model.</p>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Layout" htmlFor="ig-layout" hint={spec ? layoutOf(spec.layout).description : layout === "auto" ? "The draft picks the layout that fits." : layoutOf(layout).description}>
            <Select
              id="ig-layout"
              value={spec ? spec.layout : layout}
              disabled={Boolean(busy)}
              onChange={(e) => {
                const v = e.target.value as LayoutId | "auto";
                if (spec && v !== "auto") set({ layout: v, items: spec.items.slice(0, layoutOf(v).max) });
                else setLayout(v);
              }}
            >
              {!spec && <option value="auto">Choose for me</option>}
              {LAYOUTS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Shape" htmlFor="ig-shape">
            <Select id="ig-shape" value={shape} disabled={Boolean(busy)} onChange={(e) => setShape(e.target.value as ShapeId)}>
              {(Object.keys(SHAPES) as ShapeId[]).map((s) => (
                <option key={s} value={s}>
                  {SHAPES[s].label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Colours" htmlFor="ig-theme">
            <Select id="ig-theme" value={theme} disabled={Boolean(busy)} onChange={(e) => setTheme(e.target.value as ThemeId)}>
              {(Object.keys(THEMES) as ThemeId[]).map((t) => (
                <option key={t} value={t}>
                  {THEMES[t].label}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {!spec && (
          <div className="space-y-3 rounded-xl border border-line px-4 py-3">
            <Field label="Focus" htmlFor="ig-focus" optional hint="A section, a finding or a question to build the infographic around. Empty: the whole text.">
              <Textarea id="ig-focus" rows={2} maxLength={600} value={focus} onChange={(e) => setFocus(e.target.value)} disabled={Boolean(busy)} />
            </Field>
            <div className="flex flex-wrap gap-2">
              {canDraft && (
                <Button type="button" onClick={draft} loading={busy === "draft"} disabled={Boolean(busy)}>
                  ✨ Draft from the text
                </Button>
              )}
              {jobId ? (
                <Button type="button" variant="ghost" onClick={cancelDraft}>
                  Cancel
                </Button>
              ) : (
                <Button type="button" variant={canDraft ? "secondary" : "primary"} onClick={startBlank} disabled={Boolean(busy)}>
                  Start blank
                </Button>
              )}
            </div>
            {jobId && (
              <p className="text-sm text-fg-muted" role="status" aria-live="polite">
                {pollError ?? job?.message ?? "Starting the Visual crew…"}
              </p>
            )}
            <p className="text-xs text-fg-subtle">
              {canDraft
                ? "The draft uses only what the text says: an item with a number the text does not contain is left out, and you check every word before saving."
                : "Drafting with AI needs the SEO agent or LiteLLM; fill the infographic in yourself."}
            </p>
          </div>
        )}

        {spec && names && (
          <div className="space-y-4">
            {notes.length > 0 && (
              <Alert tone="info">
                <ul className="list-disc space-y-1 pl-4">
                  {notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </Alert>
            )}
            <Field label="Title" htmlFor="ig-title">
              <Input id="ig-title" value={spec.title} maxLength={LIMITS.title} onChange={(e) => set({ title: e.target.value })} />
            </Field>
            <Field label="Subtitle" htmlFor="ig-subtitle" optional>
              <Input id="ig-subtitle" value={spec.subtitle} maxLength={LIMITS.subtitle} onChange={(e) => set({ subtitle: e.target.value })} />
            </Field>
            {spec.layout === "comparison" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First option" htmlFor="ig-h0">
                  <Input id="ig-h0" value={spec.headers[0]} maxLength={LIMITS.header} onChange={(e) => set({ headers: [e.target.value, spec.headers[1]] })} />
                </Field>
                <Field label="Second option" htmlFor="ig-h1">
                  <Input id="ig-h1" value={spec.headers[1]} maxLength={LIMITS.header} onChange={(e) => set({ headers: [spec.headers[0], e.target.value] })} />
                </Field>
              </div>
            )}
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium text-fg">Items</legend>
              {spec.items.map((i, k) => (
                <div key={k} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                  <Input aria-label={`${names.label} ${k + 1}`} placeholder={names.label} value={i.label} maxLength={LIMITS.label} onChange={(e) => setItem(k, { label: e.target.value })} />
                  {names.value ? <Input aria-label={`${names.value} ${k + 1}`} placeholder={names.value} value={i.value} maxLength={LIMITS.value} onChange={(e) => setItem(k, { value: e.target.value })} /> : <span className="hidden sm:block" />}
                  <Button type="button" variant="ghost" size="sm" aria-label={`Remove item ${k + 1}`} onClick={() => set({ items: spec.items.filter((_, n) => n !== k) })}>
                    Remove
                  </Button>
                  <Textarea className="sm:col-span-3" aria-label={`${names.detail} ${k + 1}`} placeholder={names.detail} rows={2} value={i.detail} maxLength={LIMITS.detail} onChange={(e) => setItem(k, { detail: e.target.value })} />
                </div>
              ))}
              {spec.items.length < max && (
                <Button type="button" variant="secondary" size="sm" onClick={() => set({ items: [...spec.items, { label: "", value: "", detail: "" }] })}>
                  Add an item
                </Button>
              )}
            </fieldset>
            <Field label="Source line" htmlFor="ig-source" optional hint="Shown at the bottom, e.g. the article's title or the report the figures come from.">
              <Input id="ig-source" value={spec.source} maxLength={LIMITS.source} onChange={(e) => set({ source: e.target.value })} />
            </Field>
            <Field label="Alt text" htmlFor="ig-alt" hint="Written from the items; edit it if needed. The full text is also kept in the media library's description.">
              <Textarea id="ig-alt" rows={2} maxLength={300} value={altText} onChange={(e) => setAlt(e.target.value)} required />
            </Field>
            {check && !check.spec && (
              <Alert tone="info">
                <ul className="list-disc space-y-1 pl-4">
                  {check.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </Alert>
            )}
            {preview && (
              <figure className="space-y-1">
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview (blob URL) */}
                <img src={preview.url} alt={altText} className="w-full rounded-lg border border-line" />
                {preview.key !== key && <figcaption className="text-xs text-amber-700 dark:text-amber-300">The preview is out of date: press Preview again.</figcaption>}
              </figure>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => setSpec(null)} disabled={Boolean(busy)}>
              Start over
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
