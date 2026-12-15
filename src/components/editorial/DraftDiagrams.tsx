"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Badge } from "@/components/seo/badges";
import { Alert, Button, buttonClass } from "@/components/ui/form";

export type DraftDiagram = {
  id: string;
  section: string | null;
  status: string;
  src: string | null;
  alt: string | null;
  note: string | null;
  /** "drawio" (D-209) or "infographic-spec" (D-141/D-142, and the fallback); null before the image was made. */
  format: string | null;
  title: string | null;
  filename: string | null;
  editedBy: string | null;
};

type Msg = { ok: boolean; text: string; issues?: string[] };

/**
 * The draft's technical diagrams on the review page (D-209): each one's image, and for a draw.io diagram "Download
 * .drawio", "Open in diagrams.net" (a copy that travels in the link's #fragment, since diagrams.net cannot read the
 * site's private media) and "Upload edited .drawio", which replaces the image in the draft, drawn again from the file.
 */
export function DraftDiagrams({ diagrams }: { diagrams: DraftDiagram[] }) {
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
      <h2 id="dd-title" className="text-sm font-semibold text-fg">Technical diagrams ({diagrams.length})</h2>
      <p className="mt-1 text-sm text-fg-muted">
        The Visual crew writes each diagram as a draw.io file from its section&apos;s own words; the site checks it and draws the image from it. To change one, download it or open a copy in diagrams.net, edit it there, save it to your computer (File → Save as → Device), and upload it here: the image in the draft is replaced and drawn again from your file.
      </p>
      <ul className="mt-3 space-y-4">
        {diagrams.map((g) => {
          const m = msg[g.id];
          const drawio = g.format === "drawio";
          return (
            <li key={g.id} className="rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-fg">{g.title || g.section || "Diagram"}</span>
                {g.section && <span className="text-xs text-fg-subtle">in “{g.section}”</span>}
                <Badge t={drawio ? "blue" : g.format ? "gray" : "amber"}>{drawio ? "draw.io" : g.format === "infographic-spec" ? "infographic spec" : g.status}</Badge>
                {g.editedBy && <Badge t="violet">edited by {g.editedBy}</Badge>}
              </div>
              {g.src && (
                // eslint-disable-next-line @next/next/no-img-element -- a draft image from the media library, shown as stored
                <img src={g.src} alt={g.alt ?? ""} loading="lazy" decoding="async" className="mt-2 max-h-80 w-auto max-w-full rounded border border-line bg-white" />
              )}
              {g.note && <p className="mt-2 text-xs text-fg-muted">{g.note}</p>}
              {drawio ? (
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
              ) : g.format === "infographic-spec" ? (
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
