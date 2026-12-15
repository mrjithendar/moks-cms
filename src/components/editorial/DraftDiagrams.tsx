"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Badge } from "@/components/seo/badges";
import { Alert, Button, buttonClass } from "@/components/ui/form";

export type DraftDiagram = {
  id: string;
  /** featured_image | technical_diagram | supporting_illustration | inline_image (a Lab capture or a person's image). */
  assetType: string;
  section: string | null;
  status: string;
  src: string | null;
  alt: string | null;
  width: number | null;
  height: number | null;
  note: string | null;
  /** "drawio" (D-209) or "infographic-spec" (D-141/D-142, and the fallback); null before the image was made. */
  format: string | null;
  title: string | null;
  filename: string | null;
  editedBy: string | null;
  /** D-348: the same diagram as Mermaid text, written from the checked diagram. */
  mermaid: string | null;
  /** Why the plan gave this section a visual (D-348). */
  reason: string | null;
  /** Where the image came from (Lab run, drawn by the site, image model, media library), and the reader-facing label. */
  provenance: string | null;
  disclosure: string | null;
  costUsd: number | null;
  durationMs: number | null;
  /** Earlier versions kept after Regenerate. */
  versions: number;
  /** A person replaced the image in the draft; the pipeline leaves it alone. */
  personChose: boolean;
};

const KIND: Record<string, string> = { featured_image: "Cover", technical_diagram: "Diagram", supporting_illustration: "Illustration", inline_image: "Image" };

const secs = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

type Msg = { ok: boolean; text: string; issues?: string[] };

/**
 * The draft's images and diagrams on the review page (D-209, D-348): each one's image, why it was planned, where it came
 * from and what it cost; Regenerate (a new version, the earlier one kept in its history); for a draw.io diagram
 * "Download .drawio", "Open in diagrams.net" (a copy that travels in the link's #fragment, since diagrams.net cannot read
 * the site's private media) and "Upload edited .drawio", which replaces the image in the draft, drawn again from the
 * file; and "Copy Mermaid" when the diagram has a Mermaid source.
 */
export function DraftDiagrams({ diagrams, editable = true }: { diagrams: DraftDiagram[]; editable?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, Msg>>({});
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const say = (id: string, m: Msg) => setMsg((x) => ({ ...x, [id]: m }));

  async function open(id: string) {
    // Opened before the request, so the browser does not block it as a pop-up.
    const win = window.open("about:blank", "_blank");
    setBusy(id);
    try {
      const res = await fetch(`/api/admin/editorial/diagrams/${id}?open=1`);
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? `Request failed (${res.status}).`);
      if (win) {
        win.opener = null;
        win.location.replace(data.url);
      } else window.location.assign(data.url);
    } catch (e) {
      win?.close();
      say(id, { ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function regenerate(id: string) {
    setBusy(id);
    try {
      const res = await fetch(`/api/admin/editorial/images/${id}/regenerate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) say(id, { ok: false, text: data.error ?? `Request failed (${res.status}).` });
      else {
        say(id, { ok: true, text: "A new version is being made in the background. The current one stays in the draft until it is ready, and is kept in this image's history." });
        router.refresh();
      }
    } catch {
      say(id, { ok: false, text: "Could not reach the server." });
    } finally {
      setBusy(null);
    }
  }

  async function copyMermaid(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      say(id, { ok: true, text: "Mermaid source copied. Paste it into a mermaid code block in the editor, or into any Mermaid editor." });
    } catch {
      say(id, { ok: false, text: "Your browser did not allow copying: select the text under Mermaid source instead." });
    }
  }

  async function upload(id: string, file: File | undefined) {
    if (!file) return;
    setBusy(id);
    try {
      const xml = await file.text();
      const res = await fetch(`/api/admin/editorial/diagrams/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ xml }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; warnings?: string[] };
      if (!res.ok) say(id, { ok: false, text: data.error ?? `Request failed (${res.status}).`, issues: data.issues });
      else {
        say(id, { ok: true, text: "The diagram in the draft was replaced, drawn from your file. Its alt text is unchanged.", issues: data.warnings });
        router.refresh();
      }
    } catch {
      say(id, { ok: false, text: "Could not read the file or reach the server." });
    } finally {
      setBusy(null);
      const el = inputs.current[id];
      if (el) el.value = "";
    }
  }

  return (
    <section aria-labelledby="dd-title" className="rounded-xl border border-line bg-surface p-4 sm:p-5">
      <h2 id="dd-title" className="text-sm font-semibold text-fg">Images and diagrams ({diagrams.length})</h2>
      <p className="mt-1 text-sm text-fg-muted">
        Each visual is planned for a section that needs one (steps, parts of a system, figures), never as decoration; Lab captures are real recorded runs. Regenerate makes a new version in the background: the current one stays until the new one is ready, and a change you made in the editor meanwhile is kept. The Visual crew writes each diagram as a draw.io file from its section&apos;s own words; the site checks it and draws the image from it. To change one, download it or open a copy in diagrams.net, edit it there, save it to your computer (File → Save as → Device), and upload it here: the image in the draft is replaced and drawn again from your file.
      </p>
      <ul className="mt-3 space-y-4">
        {diagrams.map((g) => {
          const m = msg[g.id];
          const drawio = g.format === "drawio";
          const canRegenerate = editable && g.assetType !== "inline_image" && (g.status === "inserted" || g.status === "failed");
          const facts = [g.provenance, g.costUsd !== null ? `cost $${g.costUsd.toFixed(3)}` : null, g.durationMs !== null ? `took ${secs(g.durationMs)}` : null, g.versions ? `${g.versions} earlier version${g.versions === 1 ? "" : "s"}` : null].filter(Boolean);
          return (
            <li key={g.id} className="rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-fg">{g.title || g.section || KIND[g.assetType] || "Image"}</span>
                {g.section && <span className="text-xs text-fg-subtle">in “{g.section}”</span>}
                <Badge t="gray">{KIND[g.assetType] ?? "Image"}</Badge>
                {g.assetType === "technical_diagram" ? (
                  <Badge t={drawio ? "blue" : g.format ? "gray" : "amber"}>{drawio ? "draw.io" : g.format === "infographic-spec" ? "infographic spec" : g.status}</Badge>
                ) : (
                  <Badge t={g.status === "failed" ? "red" : g.status === "inserted" ? "green" : "amber"}>{g.status}</Badge>
                )}
                {g.disclosure && <Badge t="violet">{g.disclosure}</Badge>}
                {g.editedBy && <Badge t="violet">edited by {g.editedBy}</Badge>}
                {g.personChose && <Badge t="violet">kept: you changed it</Badge>}
              </div>
              {g.src && (
                // eslint-disable-next-line @next/next/no-img-element -- a draft image from the media library, shown as stored
                <img src={g.src} alt={g.alt ?? ""} width={g.width ?? undefined} height={g.height ?? undefined} loading="lazy" decoding="async" className="mt-2 h-auto max-h-80 w-auto max-w-full rounded border border-line bg-white" />
              )}
              {g.reason && <p className="mt-2 text-xs text-fg-muted">Why this section: {g.reason}</p>}
              {facts.length > 0 && <p className="mt-1 text-xs text-fg-subtle">{facts.join(" · ")}</p>}
              {g.note && <p className="mt-2 text-xs text-fg-muted">{g.note}</p>}
              {(canRegenerate || g.mermaid) && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {canRegenerate && (
                    <Button size="sm" variant="secondary" disabled={busy === g.id} onClick={() => regenerate(g.id)}>
                      {busy === g.id ? "Working…" : "Regenerate"}
                    </Button>
                  )}
                  {g.mermaid && (
                    <Button size="sm" variant="secondary" onClick={() => copyMermaid(g.id, g.mermaid!)}>
                      Copy Mermaid
                    </Button>
                  )}
                </div>
              )}
              {g.mermaid && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-fg-subtle">Mermaid source</summary>
                  <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded border border-line p-2 text-xs text-fg">{g.mermaid}</pre>
                </details>
              )}
              {drawio && editable ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <a className={buttonClass("secondary", "sm")} href={`/api/admin/editorial/diagrams/${g.id}`} download={g.filename ?? "diagram.drawio"}>
                    Download .drawio
                  </a>
                  <Button size="sm" variant="secondary" disabled={busy === g.id} onClick={() => open(g.id)}>
                    Open in diagrams.net
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy === g.id} onClick={() => inputs.current[g.id]?.click()}>
                    {busy === g.id ? "Working…" : "Upload edited .drawio"}
                  </Button>
                  <input
                    ref={(el) => {
                      inputs.current[g.id] = el;
                    }}
                    type="file"
                    accept=".drawio,.xml,application/xml,text/xml"
                    className="sr-only"
                    aria-label={`Upload an edited .drawio for ${g.title || g.section || "this diagram"}`}
                    onChange={(e) => upload(g.id, e.target.files?.[0])}
                  />
                </div>
              ) : g.format === "infographic-spec" && g.assetType === "technical_diagram" ? (
                <p className="mt-2 text-xs text-fg-subtle">Drawn from an infographic spec: there is no .drawio file to edit. Edit it in the post editor instead.</p>
              ) : null}
              {drawio && <p className="mt-2 text-xs text-fg-subtle">“Open in diagrams.net” opens a copy in a new tab: the file travels inside the link (after the #), which browsers do not send to any server; diagrams.net reads it in your browser. Your changes come back only when you upload the saved file here.</p>}
              {m && (
                <Alert tone={m.ok ? "success" : "error"}>
                  {m.text}
                  {m.issues?.length ? (
                    <ul className="mt-1 list-disc pl-5">
                      {m.issues.map((i) => (
                        <li key={i}>{i}</li>
                      ))}
                    </ul>
                  ) : null}
                </Alert>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
