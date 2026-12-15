"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input } from "@/components/ui/form";

type Settings = { enabled: boolean; images: { minWidth: number | null; minHeight: number | null; maxBytes: number | null }; duplicateSimilarity: number | null };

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
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const kb = numOrNull(maxKb);
    const pct = numOrNull(similarity);
    const body: Settings = { enabled, images: { minWidth: numOrNull(minWidth), minHeight: numOrNull(minHeight), maxBytes: kb === null ? null : Math.round(kb * 1024) }, duplicateSimilarity: pct === null ? null : pct / 100 };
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
