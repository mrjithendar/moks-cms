"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Alert, Button, Field } from "@/components/ui/form";
import type { ImportItem } from "@/lib/content-export/import";
import { importContentAction, type ImportState } from "./actions";

/** The server-action body limit (next.config.ts, 11 MB) less the form's own overhead. */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const STATUS_LABEL: Record<ImportItem["status"], string> = { created: "Created", renamed: "Created, new slug", failed: "Not imported" };

/** Upload an export (.zip, Markdown or JSON variant): every post becomes a draft, every page goes to the trash, then the report. */
export function ImportForm({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState<ImportState, FormData>(importContentAction, null);
  const [tooLarge, setTooLarge] = useState(false);
  const r = state?.report;
  return (
    <div className="space-y-4">
      <form action={action} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field label="Export file (.zip)" htmlFor="import-file" hint="A zip made by Export above, on this site or another moks-cms site, up to 10 MB: export without media files to import." error={tooLarge ? "The file is larger than 10 MB. Export again without media files: they are not imported anyway." : undefined}>
          <input
            id="import-file"
            name="file"
            type="file"
            accept=".zip,application/zip"
            required
            disabled={disabled || pending}
            aria-invalid={tooLarge || undefined}
            onChange={(e) => setTooLarge((e.target.files?.[0]?.size ?? 0) > MAX_UPLOAD_BYTES)}
            className="block w-full text-sm text-fg-muted file:mr-3 file:min-h-11 file:rounded-[var(--radius-control)] file:border file:border-line-strong file:bg-surface file:px-3 file:text-sm file:font-medium file:text-fg"
          />
        </Field>
        <Button type="submit" variant="secondary" loading={pending} disabled={disabled || tooLarge}>
          Import as drafts
        </Button>
      </form>
      {state?.error && (
        <Alert>
          {state.error}
          {state.issues?.length ? <ul className="mt-1 list-disc pl-5">{state.issues.map((i) => <li key={i}>{i}</li>)}</ul> : null}
        </Alert>
      )}
      {r && (
        <div className="space-y-3" aria-live="polite">
          <Alert tone={r.failed ? "info" : "success"}>
            {r.created} item(s) imported from {r.source}
            {r.exportedFrom ? ` (exported from ${r.exportedFrom})` : ""}: posts as drafts, pages in the trash.
            {r.renamed ? ` ${r.renamed} got a new slug because theirs was taken.` : ""}
            {r.failed ? ` ${r.failed} could not be imported (below).` : ""}
          </Alert>
          {(r.categoriesCreated.length > 0 || r.newTags.length > 0 || r.authors.length > 0 || r.problems.length > 0 || r.notImported.length > 0) && (
            <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-fg-muted">
              {r.categoriesCreated.length > 0 && <li>Categories created: {r.categoriesCreated.join(", ")}.</li>}
              {r.newTags.length > 0 && <li>New tags: {r.newTags.join(", ")}.</li>}
              {r.authors.map((a) => (
                <li key={a.slug}>
                  Byline <span className="font-mono text-xs">{a.slug}</span>: {a.mappedTo}.
                </li>
              ))}
              {r.problems.map((p) => (
                <li key={p} className="text-amber-800 dark:text-amber-200">{p}</li>
              ))}
              {r.notImported.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="min-w-full divide-y divide-line text-sm">
              <thead>
                <tr>
                  <th className="px-3 py-2 text-left text-xs font-semibold text-fg-subtle">File</th>
                  <th className="px-3 py-2 text-left text-xs font-semibold text-fg-subtle">Result</th>
                  <th className="px-3 py-2 text-left text-xs font-semibold text-fg-subtle">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.items.map((i) => (
                  <tr key={i.file}>
                    <td className="min-w-40 px-3 py-2 align-top font-mono text-xs [overflow-wrap:anywhere]">{i.file}</td>
                    <td className="px-3 py-2 align-top">
                      <span className={i.status === "failed" ? "font-medium text-red-700 dark:text-red-300" : "font-medium text-fg"}>{STATUS_LABEL[i.status]}</span>
                      {i.editHref && (
                        <>
                          {" "}
                          <Link href={i.editHref} className="link">{i.kind === "page" ? "Pages → Trash" : "Edit"}</Link>
                        </>
                      )}
                      {i.originalSlug && <div className="text-xs text-fg-subtle">{i.originalSlug} → {i.slug}</div>}
                      {i.author && <div className="text-xs text-fg-subtle">Byline: {i.author}</div>}
                    </td>
                    <td className="px-3 py-2 align-top text-fg-muted">
                      {i.error && <p className="text-red-700 dark:text-red-300">{i.error}</p>}
                      {[...(i.issues ?? []), ...i.warnings].length > 0 && (
                        <ul className="list-disc space-y-0.5 pl-4 text-xs">
                          {[...(i.issues ?? []), ...i.warnings].map((w, n) => <li key={n}>{w}</li>)}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
                {r.items.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-3 py-2 text-fg-muted">The export holds no posts or pages.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
