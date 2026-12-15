"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/admin/ui";
import { SaveBar } from "@/components/admin/SaveBar";
import { Alert, Field, Input } from "@/components/ui/form";

const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

/**
 * Editorial → Editorial Settings → Writing → Images → Images in drafts (D-153): how many article images and infographics each calendar
 * draft gets besides its cover. Both start empty: none until set.
 */
export function DraftImagesCard({ initial }: { initial: { articleImages: number | null; infographics: number | null } }) {
  const router = useRouter();
  const [articleImages, setArticleImages] = useState(initial.articleImages?.toString() ?? "");
  const [infographics, setInfographics] = useState(initial.infographics?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/editorial/images", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ articleImages: numOrNull(articleImages), infographics: numOrNull(infographics) }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[] };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `Request failed (${res.status})`, issues: data.issues });
      else {
        setMsg({ ok: true, text: "Saved. Drafts written from now on use it." });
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
        <fieldset className="space-y-4">
          <legend className="text-base font-semibold text-fg">Images in calendar drafts</legend>
          <p className="text-sm text-fg-muted">
            Every calendar draft gets its cover (16:9) automatically. Here you choose how many more it gets. An article image is generated from one section&apos;s own text (3:2) and goes at the end of the longest sections; an infographic is a technical diagram of the section richest in figures, dates and system parts: the Visual crew writes it as a draw.io file and the site checks it and draws it, so every label is the article&apos;s (you can download the .drawio, edit it in diagrams.net and upload it again on the draft&apos;s review page). They are added to the draft (never to a published post); you see them in the editor and can remove them. A failed one never holds publishing back, only a missing cover does. Generation limits (Image generation) apply.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Article images per draft" htmlFor="article-images" optional hint="Empty: none.">
              <Input id="article-images" type="number" inputMode="numeric" min={1} max={6} value={articleImages} onChange={(e) => setArticleImages(e.target.value)} />
            </Field>
            <Field label="Infographics per draft" htmlFor="infographics" optional hint="Empty: none.">
              <Input id="infographics" type="number" inputMode="numeric" min={1} max={3} value={infographics} onChange={(e) => setInfographics(e.target.value)} />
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
      <SaveBar label={busy ? "Saving…" : "Save images in drafts"} what="images in drafts" busy={busy} />
    </form>
  );
}
