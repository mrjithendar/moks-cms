"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input } from "@/components/ui/form";

type Originality = { minScore: number | null; sourceOverlap: number; paragraphCopy: number };
type Settings = { enabled: boolean; images: { minWidth: number | null; minHeight: number | null; maxBytes: number | null }; duplicateSimilarity: number | null; originality?: Originality };

/** KAN-171 (D-389): what a document saved before the originality limits existed reads as (originality.ts). */
const ORIGINALITY_DEFAULTS: Originality = { minScore: 60, sourceOverlap: 0.15, paragraphCopy: 0.6 };

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));
const str = (v: number | null) => (v === null ? "" : String(v));

/**
 * Editorial → Editorial Settings → Writing → Quality Controls → Quality review (D-180): the quality gate before human review, and your own limits for
 * the image and duplicate checks. Off and empty until you set them.
 */
export function QualitySettingsCard({ initial }: { initial: Settings }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [minWidth, setMinWidth] = useState(str(initial.images.minWidth));
  const [minHeight, setMinHeight] = useState(str(initial.images.minHeight));
  const [maxKb, setMaxKb] = useState(initial.images.maxBytes === null ? "" : String(Math.round(initial.images.maxBytes / 1024)));
  const [similarity, setSimilarity] = useState(initial.duplicateSimilarity === null ? "" : String(Math.round(initial.duplicateSimilarity * 100)));
  const orig = initial.originality ?? ORIGINALITY_DEFAULTS;
  const [minScore, setMinScore] = useState(str(orig.minScore));
  const [sourceOverlap, setSourceOverlap] = useState(String(Math.round(orig.sourceOverlap * 100)));
  const [paragraphCopy, setParagraphCopy] = useState(String(Math.round(orig.paragraphCopy * 100)));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const kb = numOrNull(maxKb);
    const pct = numOrNull(similarity);
    const overlap = numOrNull(sourceOverlap);
    const copy = numOrNull(paragraphCopy);
    const body: Settings = {
      enabled,
      images: { minWidth: numOrNull(minWidth), minHeight: numOrNull(minHeight), maxBytes: kb === null ? null : Math.round(kb * 1024) },
      duplicateSimilarity: pct === null ? null : pct / 100,
      originality: { minScore: numOrNull(minScore), sourceOverlap: overlap === null ? ORIGINALITY_DEFAULTS.sourceOverlap : overlap / 100, paragraphCopy: copy === null ? ORIGINALITY_DEFAULTS.paragraphCopy : copy / 100 },
    };
    try {
      const res = await fetch("/api/admin/editorial/quality/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. The pipeline uses it on its next tick." });
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-6">
      <Card>
        <fieldset className="space-y-3">
          <legend className="text-base font-semibold text-fg">Quality gate</legend>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="mt-1" />
            <span>
              <span className="block font-medium text-fg">Check every calendar draft and wait for a person&apos;s approval</span>
              <span className="block text-fg-muted">
                Once its images are in, each draft is checked: content (sources, evidence, unsupported claims, technical accuracy, duplicates, search intent, readability, structure), SEO (titles, meta description, slug, canonical, Open Graph, structured data, internal links, cannibalization), images (the Visual Auditor looks at every image file: relevance, accuracy, alt text, size, attribution, diagrams) and workflow (topic, schedule). A draft that passes every mandatory check waits as <strong>Ready for review</strong> until a person approves it; one that fails, or that a check could not judge, stops as <strong>Validation failed</strong> with the reasons. Editing the post checks it again. Off: drafts are validated as before and you can still run the checks from an item&apos;s quality report. Nothing here publishes: after approval your publishing policy applies.
              </span>
            </span>
          </label>
        </fieldset>
      </Card>
      <Card>
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Your limits</legend>
          <p className="text-sm text-fg-muted">Empty: that part is not checked (dimensions and size are still reported). Every image the article shows is measured: its cover, social image and each image in the text.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Minimum image width (px)" htmlFor="q-min-width" optional hint="Empty: not checked.">
              <Input id="q-min-width" type="number" inputMode="numeric" min={1} max={20000} value={minWidth} onChange={(e) => setMinWidth(e.target.value)} />
            </Field>
            <Field label="Minimum image height (px)" htmlFor="q-min-height" optional hint="Empty: not checked.">
              <Input id="q-min-height" type="number" inputMode="numeric" min={1} max={20000} value={minHeight} onChange={(e) => setMinHeight(e.target.value)} />
            </Field>
            <Field label="Largest image file (KB)" htmlFor="q-max-kb" optional hint="Empty: not checked.">
              <Input id="q-max-kb" type="number" inputMode="numeric" min={1} max={204800} value={maxKb} onChange={(e) => setMaxKb(e.target.value)} />
            </Field>
          </div>
          <Field label="Duplicate content: text similarity to another live post (%)" htmlFor="q-similarity" optional hint="At or above it, the duplicate-content check fails. Empty: the closest post is reported, never failed.">
            <Input id="q-similarity" type="number" inputMode="numeric" min={5} max={100} value={similarity} onChange={(e) => setSimilarity(e.target.value)} />
          </Field>
        </fieldset>
      </Card>
      <Card>
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Originality</legend>
          <p className="text-sm text-fg-muted">
            Each draft gets an originality score (0–100) from how much of its wording is in its research sources or the site&apos;s published posts, generic introductions and filler, repeated paragraphs, and what only it has (Lab output, the author&apos;s experience, its own diagrams). Quotes and code are never counted as copying. A draft that copies a source is blocked from approval, whatever the quality gate says.
          </p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Minimum originality score" htmlFor="q-min-originality" optional hint="Under it, a warning. Empty: the score is reported only.">
              <Input id="q-min-originality" type="number" inputMode="numeric" min={1} max={100} value={minScore} onChange={(e) => setMinScore(e.target.value)} />
            </Field>
            <Field label="Copying: article found in one source (%)" htmlFor="q-source-overlap" hint="Above it, source copying fails. Empty: 15%.">
              <Input id="q-source-overlap" type="number" inputMode="numeric" min={1} max={100} value={sourceOverlap} onChange={(e) => setSourceOverlap(e.target.value)} />
            </Field>
            <Field label="Copying: paragraph found in one source (%)" htmlFor="q-paragraph-copy" hint="At or above it, a paragraph of 20 words or more is a copy. Empty: 60%.">
              <Input id="q-paragraph-copy" type="number" inputMode="numeric" min={30} max={100} value={paragraphCopy} onChange={(e) => setParagraphCopy(e.target.value)} />
            </Field>
          </div>
        </fieldset>
      </Card>
      {msg && (
        <Alert tone={msg.ok ? "success" : "error"}>
          {msg.text}
          {msg.issues?.length ? (
            <ul className="mt-1 list-disc pl-5">
              {msg.issues.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      )}
      <SaveBar label={busy ? "Saving…" : "Save quality review"} what="quality review" busy={busy} />
    </form>
  );
}
