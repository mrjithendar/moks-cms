"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Field, Input, Select } from "@/components/ui/form";

/**
 * Settings → AI & SEO → Lab → MOKS-Labs branding: the editor with live previews, and rollback (KAN-197, D-431). Each
 * request goes to /api/admin/lab/brand, which is admin only and audit-logged. Previews are drawn by the same engine
 * that brands real evidence, on synthetic frames, and save nothing.
 */

export type EditableBrand = {
  enabled: boolean;
  text: string;
  icon: "terminal" | "none";
  attribution: { enabled: boolean; text: string };
  position: string;
  opacity: number;
  size: number;
  padding: number;
  backing: boolean;
  logo: { type: string; sha256: string } | null;
  apply: { image: boolean; video: boolean; gif: boolean };
};

type LogoChoice = null | { keep: true } | { type: "svg" | "png"; base64: string };
const FRAMES = [
  { background: "light", device: "desktop" },
  { background: "dark", device: "desktop" },
  { background: "light", device: "mobile" },
  { background: "dark", device: "mobile" },
] as const;

async function post(body: unknown): Promise<{ ok: boolean; out: Record<string, unknown> }> {
  const res = await fetch("/api/admin/lab/brand", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, out };
}
const message = (out: Record<string, unknown>, fallback: string) => {
  const issues = Array.isArray(out.issues) ? (out.issues as string[]).slice(1) : [];
  return [typeof out.error === "string" ? out.error : fallback, ...issues].join(" ");
};

export function LabBrandEditor({ initial, defaults, positions }: { initial: EditableBrand; defaults: EditableBrand; positions: string[] }) {
  const router = useRouter();
  const [s, setS] = useState<EditableBrand>(initial);
  const [logo, setLogo] = useState<LogoChoice>(initial.logo ? { keep: true } : null);
  const [note, setNote] = useState("");
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [previewError, setPreviewError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settings = { ...s, logo };
  const key = JSON.stringify(settings);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      const body = JSON.parse(key) as Record<string, unknown>;
      const next: Record<string, string> = {};
      for (const f of FRAMES) {
        const { ok, out } = await post({ action: "preview", settings: body, ...f }).catch(() => ({ ok: false, out: {} as Record<string, unknown> }));
        if (!ok) {
          setPreviewError(message(out, "The preview could not be drawn."));
          return;
        }
        next[`${f.background}-${f.device}`] = String(out.png ?? "");
      }
      setPreviewError("");
      setPreviews(next);
    }, 350);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [key]);

  const set = <K extends keyof EditableBrand>(k: K, v: EditableBrand[K]) => setS((p) => ({ ...p, [k]: v }));
  async function save() {
    setBusy(true);
    setError("");
    setSaved("");
    const { ok, out } = await post({ action: "save", settings, ...(note.trim() ? { note: note.trim() } : {}) }).catch(() => ({ ok: false, out: { error: "The request did not reach the site." } as Record<string, unknown> }));
    setBusy(false);
    if (!ok) return setError(message(out, "The settings could not be saved."));
    const active = out.active as { version?: number } | undefined;
    setSaved(`Saved as version ${active?.version ?? "?"}.`);
    router.refresh();
  }
  async function onLogo(file: File | undefined) {
    if (!file) return;
    const type = file.type === "image/svg+xml" ? "svg" : file.type === "image/png" ? "png" : null;
    if (!type) return setError("The logo must be an SVG or a PNG with transparency.");
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (const b of buf) bin += String.fromCharCode(b);
    setLogo({ type, base64: btoa(bin) });
  }

  return (
    <div className="space-y-4" data-testid="lab-brand-editor">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Watermarking" htmlFor="brand-enabled" hint="Off: nothing new is published, originals stay private.">
          <Select id="brand-enabled" value={s.enabled ? "on" : "off"} onChange={(e) => set("enabled", e.target.value === "on")}>
            <option value="on">On</option>
            <option value="off">Paused</option>
          </Select>
        </Field>
        <Field label="Text" htmlFor="brand-text" hint="Letters, digits, spaces, dots, dashes and underscores.">
          <Input id="brand-text" value={s.text} maxLength={40} onChange={(e) => set("text", e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Terminal icon" htmlFor="brand-icon">
          <Select id="brand-icon" value={s.icon} onChange={(e) => set("icon", e.target.value as EditableBrand["icon"])}>
            <option value="terminal">&gt;_ before the text</option>
            <option value="none">None</option>
          </Select>
        </Field>
        <Field label="Position" htmlFor="brand-position" hint="Moved automatically if it would cover protected content.">
          <Select id="brand-position" value={s.position} onChange={(e) => set("position", e.target.value)}>
            {positions.map((p) => (
              <option key={p} value={p}>{p.replace("-", " ")}</option>
            ))}
          </Select>
        </Field>
        <Field label={`Opacity: ${Math.round(s.opacity * 100)}%`} htmlFor="brand-opacity">
          <Input id="brand-opacity" type="range" min={0.2} max={0.9} step={0.05} value={s.opacity} onChange={(e) => set("opacity", Number(e.target.value))} />
        </Field>
        <Field label={`Size: ${Math.round(s.size * 100)}%`} htmlFor="brand-size" hint="Relative to the frame; always readable, never large.">
          <Input id="brand-size" type="range" min={0.5} max={2} step={0.05} value={s.size} onChange={(e) => set("size", Number(e.target.value))} />
        </Field>
        <Field label={`Margin: ${(s.padding * 100).toFixed(1)}%`} htmlFor="brand-padding">
          <Input id="brand-padding" type="range" min={0.01} max={0.06} step={0.005} value={s.padding} onChange={(e) => set("padding", Number(e.target.value))} />
        </Field>
        <Field label="Backing plate" htmlFor="brand-backing" hint="A soft plate keeps the mark readable on busy frames.">
          <Select id="brand-backing" value={s.backing ? "on" : "off"} onChange={(e) => set("backing", e.target.value === "on")}>
            <option value="on">On</option>
            <option value="off">Off</option>
          </Select>
        </Field>
        <Field label="Website attribution" htmlFor="brand-attribution" optional>
          <div className="flex gap-2">
            <Select id="brand-attribution" value={s.attribution.enabled ? "on" : "off"} onChange={(e) => set("attribution", { ...s.attribution, enabled: e.target.value === "on" })}>
              <option value="off">Off</option>
              <option value="on">On</option>
            </Select>
            <Input aria-label="Attribution domain" value={s.attribution.text} maxLength={60} onChange={(e) => set("attribution", { ...s.attribution, text: e.target.value })} autoComplete="off" />
          </div>
        </Field>
        <Field label="Logo" htmlFor="brand-logo" optional hint="SVG (no scripts or links) or PNG with transparency, 256 KiB at most.">
          <div className="flex flex-wrap items-center gap-2">
            <Input id="brand-logo" type="file" accept="image/svg+xml,image/png" onChange={(e) => onLogo(e.target.files?.[0])} />
            {logo && (
              <Button type="button" variant="secondary" onClick={() => setLogo(null)}>
                Remove logo
              </Button>
            )}
          </div>
        </Field>
        <Field label="Apply to" htmlFor="brand-apply-image">
          <div className="flex flex-wrap gap-3 text-sm">
            {(["image", "gif", "video"] as const).map((k) => (
              <label key={k} className="flex items-center gap-1">
                <input id={`brand-apply-${k}`} type="checkbox" checked={s.apply[k]} onChange={(e) => set("apply", { ...s.apply, [k]: e.target.checked })} />
                {k === "image" ? "Images" : k === "gif" ? "GIFs" : "Video"}
              </label>
            ))}
          </div>
        </Field>
      </div>
      <div>
        <p className="mb-2 text-xs text-fg-subtle">Live preview (not saved): light and dark frames, desktop and phone sizes. The shaded band on the phone frame is protected content the mark keeps clear of.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="lab-brand-previews">
          {FRAMES.map((f) => {
            const png = previews[`${f.background}-${f.device}`];
            return (
              <figure key={`${f.background}-${f.device}`} className="space-y-1">
                {png ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`data:image/png;base64,${png}`} alt={`Watermark preview on a ${f.background} ${f.device} frame`} className="max-h-64 w-full rounded border border-border object-contain" />
                ) : (
                  <div className="flex h-32 items-center justify-center rounded border border-border text-xs text-fg-subtle">Drawing…</div>
                )}
                <figcaption className="text-xs text-fg-subtle">{f.background}, {f.device}</figcaption>
              </figure>
            );
          })}
        </div>
        {previewError && <Alert>{previewError}</Alert>}
      </div>
      <Field label="Note" htmlFor="brand-note" optional hint="Kept with the version and in the audit log.">
        <Input id="brand-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="button" loading={busy} onClick={save}>
          Save branding
        </Button>
        <Button type="button" variant="secondary" onClick={() => { setS({ ...defaults, logo: null }); setLogo(null); }}>
          Reset to defaults
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      {saved && <Alert tone="success">{saved}</Alert>}
    </div>
  );
}

export function LabBrandRollback({ version }: { version: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function rollback() {
    setBusy(true);
    setError("");
    const { ok, out } = await post({ action: "rollback", version }).catch(() => ({ ok: false, out: { error: "The request did not reach the site." } as Record<string, unknown> }));
    setBusy(false);
    if (!ok) return setError(message(out, "The rollback failed."));
    router.refresh();
  }
  return (
    <div className="space-y-1">
      <Button type="button" variant="secondary" loading={busy} onClick={rollback}>
        Use this version
      </Button>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
