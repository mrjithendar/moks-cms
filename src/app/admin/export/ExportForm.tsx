"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { Alert, Button, Field, Input } from "@/components/ui/form";
import { startExportAction } from "./actions";

const SCOPES = [
  { id: "blog", label: "Articles" },
  { id: "news", label: "News" },
  { id: "projects", label: "Projects" },
  { id: "pages", label: "Pages" },
] as const;
const STATUSES = [
  { id: "published", label: "Published" },
  { id: "scheduled", label: "Scheduled" },
  { id: "draft", label: "Draft" },
  { id: "review", label: "In review" },
  { id: "archived", label: "Archived" },
] as const;

const box = "flex min-h-11 items-center gap-2 text-sm text-fg";

/**
 * What to export and how. Without media files the zip downloads at once (GET /api/admin/content-export, streamed);
 * with them the export is queued as a background job and the page shows its progress and, when it is ready, a link.
 */
export function ExportForm({ mediaAvailable, mediaMessage, disabled }: { mediaAvailable: boolean; mediaMessage: string; disabled: boolean }) {
  const router = useRouter();
  const [withMedia, setWithMedia] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);
  const [pending, start] = useTransition();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage(null);
    const form = new FormData(e.currentTarget);
    if (!form.getAll("scopes").length) return setMessage({ ok: false, text: "Choose at least one collection or Pages." });
    if (!form.getAll("statuses").length) return setMessage({ ok: false, text: "Choose at least one status." });
    if (!withMedia) {
      const query = new URLSearchParams();
      for (const [k, v] of form) if (typeof v === "string" && v && k !== "includeMedia") query.append(k, v);
      // A plain link click: the browser saves the streamed zip (Content-Disposition) and the page stays.
      const link = document.createElement("a");
      link.href = `/api/admin/content-export?${query}`;
      link.click();
      setMessage({ ok: true, text: "Your download starts in a moment." });
      return;
    }
    start(async () => {
      const r = await startExportAction(form);
      if (r.ok) {
        setMessage({ ok: true, text: r.message ?? "Export queued." });
        router.refresh();
      } else setMessage({ ok: false, text: r.error, issues: r.issues });
    });
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-5 md:grid-cols-2">
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-fg">Collections</legend>
          <div className="grid grid-cols-2 gap-x-4">
            {SCOPES.map((s) => (
              <label key={s.id} className={box}>
                <input type="checkbox" name="scopes" value={s.id} defaultChecked disabled={disabled} /> {s.label}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold text-fg">Status of posts</legend>
          <div className="grid grid-cols-2 gap-x-4">
            {STATUSES.map((s) => (
              <label key={s.id} className={box}>
                <input type="checkbox" name="statuses" value={s.id} defaultChecked disabled={disabled} /> {s.label}
              </label>
            ))}
          </div>
          <p className="mt-1 text-sm text-fg-subtle">Posts in the trash are never exported. Pages have no status.</p>
        </fieldset>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From" htmlFor="export-from" optional hint="Posts by publication date (never published: the day they were created); pages by their last update. Days in editorial time (IST).">
          <Input id="export-from" name="from" type="date" disabled={disabled} />
        </Field>
        <Field label="To" htmlFor="export-to" optional>
          <Input id="export-to" name="to" type="date" disabled={disabled} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-semibold text-fg">Format</legend>
        <div className="flex flex-wrap gap-x-6">
          <label className={box}>
            <input type="radio" name="variant" value="markdown" defaultChecked disabled={disabled} /> Markdown (one .md file per post and page, fields in front matter)
          </label>
          <label className={box}>
            <input type="radio" name="variant" value="json" disabled={disabled} /> JSON (one .json file per post and page)
          </label>
        </div>
      </fieldset>
      <div>
        <label className={box}>
          <input type="checkbox" name="includeMedia" value="1" checked={withMedia} onChange={(e) => setWithMedia(e.target.checked)} disabled={disabled || !mediaAvailable} /> Include media files
        </label>
        <p className="text-sm text-fg-subtle">
          {mediaAvailable
            ? "Adds the media library files the exported posts and pages use. Built in the background and stored in the bucket; the download link works for 15 minutes from each click, and the archive is deleted after 24 hours."
            : mediaMessage}
        </p>
      </div>
      {message && (
        <Alert tone={message.ok ? "success" : "error"}>
          {message.text}
          {message.issues?.length ? <ul className="mt-1 list-disc pl-5">{message.issues.map((i) => <li key={i}>{i}</li>)}</ul> : null}
        </Alert>
      )}
      <Button type="submit" loading={pending} disabled={disabled}>
        {withMedia ? "Build export with media files" : "Download export (.zip)"}
      </Button>
    </form>
  );
}
