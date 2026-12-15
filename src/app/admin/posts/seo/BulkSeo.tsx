"use client";

import Link from "@/components/admin/AdminLink";
import { useEffect, useState, useTransition, type MouseEvent } from "react";
import { StatusPill, Table, td, th } from "@/components/admin/ui";
import { Alert, Button, Input, Textarea } from "@/components/ui/form";
import { DESCRIPTION_LENGTH, metaDescriptionCount, SEO_TITLE_MAX, seoTitleCount } from "@/lib/seo/field-limits";
import { bulkSeoAction, loadLatestPostAction, type SeoEdit } from "../actions";

export type SeoRowView = {
  id: string;
  title: string;
  /** The summary: the meta description when the post has none. */
  description: string;
  collection: string;
  slug: string;
  status: string;
  categoryLabel: string;
  version: number;
  seoTitle: string | null;
  seoDescription: string | null;
  noindex: boolean;
};

type Values = { seoTitle: string; seoDescription: string; noindex: boolean };
type RowError = { message: string; issues?: string[]; conflict?: { version: number; savedAt: string } };
/** A row as the browser holds it: the version and values last saved, the unsaved edit, and the last save's outcome. */
type RowState = { version: number; saved: Values; edit: Values; error?: RowError; done?: string };

const valuesOf = (r: { seoTitle: string | null; seoDescription: string | null; noindex: boolean }): Values => ({
  seoTitle: r.seoTitle ?? "",
  seoDescription: r.seoDescription ?? "",
  noindex: r.noindex,
});
const same = (a: Values, b: Values) => a.seoTitle === b.seoTitle && a.seoDescription === b.seoDescription && a.noindex === b.noindex;
const LEAVE = "You have unsaved SEO changes. Leave anyway?";

/**
 * The bulk SEO table. Edits stay in the browser until Save, which sends the changed rows only; a row that saved takes
 * its new version, a row that did not keeps the edit and shows why (a newer save elsewhere, an invalid value, no
 * permission), so it can be fixed and saved again.
 */
export function BulkSeo({
  rows,
  shortBelow,
  total,
  pagination,
}: {
  rows: SeoRowView[];
  /** A meta description shorter than this is called short (the SEO checks' minimum). */
  shortBelow: number;
  total: number;
  pagination: { page: number; pages: number; newer: string | null; older: string | null };
}) {
  const [state, setState] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(rows.map((r) => [r.id, { version: r.version, saved: valuesOf(r), edit: valuesOf(r) }])),
  );
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const changed = rows.filter((r) => state[r.id] && !same(state[r.id]!.edit, state[r.id]!.saved));

  // Warn before leaving with unsaved edits (reload, the filter form, another address).
  useEffect(() => {
    if (changed.length === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [changed.length]);

  const update = (id: string, f: (row: RowState) => RowState) => setState((s) => (s[id] ? { ...s, [id]: f(s[id]!) } : s));
  const edit = (id: string, patch: Partial<Values>) => update(id, (row) => ({ ...row, edit: { ...row.edit, ...patch }, done: undefined }));

  function save() {
    const batch: SeoEdit[] = changed.map((r) => {
      const row = state[r.id]!;
      // Like the editor: an emptied field is cleared (the post title or summary is used again).
      return { id: r.id, version: row.version, seoTitle: row.edit.seoTitle || null, seoDescription: row.edit.seoDescription || null, noindex: row.edit.noindex };
    });
    if (batch.length === 0) return;
    setMessage(null);
    start(async () => {
      const result = await bulkSeoAction(batch).catch(() => null);
      if (!result) return setMessage({ ok: false, text: "Could not reach the server. Your edits are kept; try again." });
      if (!result.ok) return setMessage({ ok: false, text: result.error });
      setState((s) => {
        const next = { ...s };
        for (const r of result.rows) {
          const row = next[r.id];
          if (!row) continue;
          if (r.ok) {
            const saved = valuesOf(r);
            next[r.id] = { version: r.version, saved, edit: saved, done: r.message };
          } else {
            next[r.id] = { ...row, error: { message: r.error, issues: r.issues, conflict: r.conflict }, done: undefined };
          }
        }
        return next;
      });
      const failed = result.rows.filter((r) => !r.ok).length;
      const saved = result.rows.length - failed;
      setMessage(
        failed === 0
          ? { ok: true, text: `${saved} post(s) saved.` }
          : { ok: false, text: `${saved} saved, ${failed} not saved. The rows that were not saved keep your edits; each says why.` },
      );
    });
  }

  function discard() {
    if (!window.confirm(`Discard your changes to ${changed.length} post(s)?`)) return;
    setState((s) => Object.fromEntries(Object.entries(s).map(([id, row]) => [id, { ...row, edit: row.saved, error: undefined }])));
    setMessage(null);
  }

  /** After a conflict: take the newer saved version (this row's edit is dropped). */
  async function loadLatest(id: string) {
    if (!window.confirm("Load the newer version of this post's SEO fields? Your edit to this row is replaced.")) return;
    try {
      const latest = await loadLatestPostAction(id);
      const saved = valuesOf(latest.value);
      update(id, () => ({ version: latest.version, saved, edit: saved, done: "Loaded the latest version." }));
    } catch {
      update(id, (row) => ({ ...row, error: { message: "Could not load the latest version. Reload the page." } }));
    }
  }

  /** After a conflict: base this row on the newer version, so the next Save replaces its SEO fields with the edit. */
  function overwrite(id: string, conflict: { version: number }) {
    if (!window.confirm("Replace the newer version's SEO title, meta description and noindex with yours on the next Save? Its other changes are kept, and it stays in the revision history.")) return;
    update(id, (row) => ({ ...row, version: conflict.version, error: undefined, done: "Will overwrite on the next Save." }));
  }

  const guard = (e: MouseEvent) => {
    if (changed.length > 0 && !window.confirm(LEAVE)) e.preventDefault();
  };

  return (
    <div className="space-y-4">
      {/* The Save bar stays in view while the posts scroll by (D-335): on a phone each post is a card a screen tall. */}
      <div className="sticky top-[calc(var(--spacing-chrome)+var(--admin-menu-bar,0px)+0.5rem)] z-10 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-3 shadow-sm">
        <span className="mr-2 text-sm font-medium" aria-live="polite">
          {changed.length > 0 ? `${changed.length} changed post(s) not saved yet` : `${total} post(s) match`}
        </span>
        <Button onClick={save} loading={pending} disabled={changed.length === 0}>Save changes</Button>
        {changed.length > 0 && <Button variant="ghost" onClick={discard} disabled={pending}>Discard changes</Button>}
      </div>
      {message && <Alert tone={message.ok ? "success" : "error"}>{message.text}</Alert>}
      <Table
        head={
          <tr>
            <th className={th}>Post</th>
            <th className={th}>SEO title</th>
            <th className={th}>Meta description</th>
            <th className={th}>Noindex</th>
            <th className={th}>Result</th>
          </tr>
        }
      >
        {rows.length === 0 && (
          <tr>
            <td className={td} colSpan={5}>No posts match.</td>
          </tr>
        )}
        {rows.map((r) => {
          const row = state[r.id]!;
          const dirty = !same(row.edit, row.saved);
          const metaLength = (row.edit.seoDescription || r.description).trim().length;
          return (
            <tr key={r.id} className={dirty ? "bg-brand-50/50 dark:bg-brand-500/5" : undefined}>
              <td className={`${td} min-w-56`}>
                <Link href={`/admin/posts/${r.id}`} onClick={guard} className="font-medium leading-snug text-fg hover:underline [overflow-wrap:anywhere]">{r.title}</Link>
                <p className="mt-1 text-xs text-fg-subtle">{r.collection} · {r.categoryLabel}</p>
                <div className="mt-1.5"><StatusPill status={r.status} /></div>
              </td>
              <td className={`${td} min-w-64`}>
                <label htmlFor={`seo-title-${r.id}`} className="sr-only">SEO title for {r.title}</label>
                <Input id={`seo-title-${r.id}`} value={row.edit.seoTitle} maxLength={SEO_TITLE_MAX} placeholder={r.title}
                  onChange={(e) => edit(r.id, { seoTitle: e.target.value })} />
                <p className="mt-1 text-xs text-fg-subtle">{seoTitleCount(row.edit.seoTitle)}.{row.edit.seoTitle ? "" : " Empty: the post title is used."}</p>
              </td>
              <td className={`${td} min-w-80`}>
                <label htmlFor={`seo-description-${r.id}`} className="sr-only">Meta description for {r.title}</label>
                <Textarea id={`seo-description-${r.id}`} rows={3} maxLength={DESCRIPTION_LENGTH.max} value={row.edit.seoDescription} placeholder={r.description}
                  onChange={(e) => edit(r.id, { seoDescription: e.target.value })} />
                <p className="mt-1 text-xs text-fg-subtle">
                  {metaDescriptionCount(row.edit.seoDescription)}.{row.edit.seoDescription ? "" : " Empty: the summary is used."}
                  {metaLength < shortBelow && <span className="text-warning"> Short: under {shortBelow} characters in search results.</span>}
                </p>
              </td>
              <td className={td}>
                <label className="inline-flex min-h-10 items-center gap-2 sm:min-h-0">
                  <input type="checkbox" aria-label={`Hide ${r.title} from search engines (noindex)`} checked={row.edit.noindex}
                    className="max-sm:h-5 max-sm:w-5" onChange={(e) => edit(r.id, { noindex: e.target.checked })} />
                  <span aria-hidden="true" className="text-sm text-fg sm:hidden">Hide from search engines</span>
                </label>
              </td>
              <td className={`${td} min-w-48`}>
                {row.error ? (
                  <div className="space-y-1 text-xs text-danger" role="alert">
                    <p className="font-semibold">Not saved: {row.error.message}</p>
                    {row.error.issues && row.error.issues.length > 0 && <ul className="list-disc pl-4">{row.error.issues.map((i) => <li key={i}>{i}</li>)}</ul>}
                    {row.error.conflict && (
                      <p className="flex flex-wrap gap-x-3 gap-y-1">
                        <button type="button" className="font-semibold underline" onClick={() => loadLatest(r.id)}>Load latest</button>
                        <button type="button" className="underline" onClick={() => overwrite(r.id, row.error!.conflict!)}>Overwrite with mine</button>
                      </p>
                    )}
                  </div>
                ) : dirty ? (
                  <span className="text-xs font-medium text-warning">Not saved yet</span>
                ) : row.done ? (
                  <span className="text-xs text-success">{row.done}</span>
                ) : null}
              </td>
            </tr>
          );
        })}
      </Table>
      {pagination.pages > 1 && (
        <nav aria-label="Pages" className="mt-6 flex items-center justify-between gap-4 text-sm">
          {pagination.newer ? <Link href={pagination.newer} onClick={guard} className="rounded-lg px-3 py-2 font-medium underline">← Newer</Link> : <span />}
          <span className="text-fg-muted">Page {pagination.page} of {pagination.pages}</span>
          {pagination.older ? <Link href={pagination.older} onClick={guard} className="rounded-lg px-3 py-2 font-medium underline">Older →</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
