"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";
import { labBlockAnchor } from "@/lib/editorial/lab-transcript";
import type { CrewNote } from "@/lib/seo-intel/handoff";
import { isLinkCheckNote, noteText, splitNotes } from "@/lib/seo-intel/note-kind";

type Props = {
  postId: string;
  notes: { flags: CrewNote[]; incomplete: string | null; incompleteBlocks: boolean; incompleteFixedBy: string | null; draftId?: string };
  /** Admins only: marking an error fixed lets the article through validation (D-198); a link-check warning (KAN-133) can be marked fixed too. */
  canResolve: boolean;
};

/**
 * The AI draft's notes above the editor. A "Must fix" error blocks validation and scheduling until a person fixes the
 * text and marks it fixed here; the item is then checked again at once (D-198, KAN-36). The writer's notes for the
 * editor (what it changed, what data it lacked) ask nothing of anyone: they are listed apart, closed, so the count
 * is what needs checking (D-215).
 */
export function CrewNotes({ postId, notes, canResolve }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { check, writer } = splitNotes(notes.flags.map((f, i) => ({ ...f, i })));
  const total = check.length + (notes.incomplete ? 1 : 0);
  const resolve = async (key: string, body: { message: string } | { incomplete: true }) => {
    const warning = "message" in body && isLinkCheckNote(body.message) && !notes.flags.some((f) => f.message === body.message && f.severity === "error");
    if (!window.confirm(warning ? "Mark this link fixed? Do it after correcting or removing the link in the article." : "Mark this fixed? Do it only after correcting the article: it no longer blocks validation or scheduling.")) return;
    setBusy(key);
    setError(null);
    try {
      const res = await fetch(`/api/admin/posts/${postId}/draft-flags`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? `Request failed (${res.status}).`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const fixButton = (key: string, body: { message: string } | { incomplete: true }) =>
    canResolve ? (
      <Button type="button" variant="secondary" size="sm" className="ml-2" loading={busy === key} disabled={busy !== null} onClick={() => resolve(key, body)}>
        Mark fixed
      </Button>
    ) : null;
  return (
    <details open={total > 0} className="mb-4 rounded-lg border border-amber-600/30 bg-warning-soft p-3 text-sm text-warning-strong">
      <summary className="cursor-pointer font-medium">
        {total > 0 ? `AI draft notes: check these before publishing (${total})` : "AI draft notes: nothing to check"}
        {writer.length > 0 && <span className="font-normal"> · {writer.length} writer&apos;s {writer.length === 1 ? "note" : "notes"}</span>}
      </summary>
      {total > 0 && (
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {notes.incomplete && (
          <li>
            {notes.incompleteBlocks ? (
              <>
                <strong>Incomplete:</strong> {notes.incomplete}. Check it and finish what is missing here.
                {fixButton("incomplete", { incomplete: true })}
              </>
            ) : (
              <span className="line-through decoration-1">Incomplete: {notes.incomplete}.</span>
            )}
            {notes.incompleteFixedBy && <span> Marked fixed by {notes.incompleteFixedBy}.</span>}
          </li>
        )}
        {check.map((f) => (
          <li key={f.i}>
            {f.resolved ? (
              <>
                <span className="line-through decoration-1">{f.message}</span> <span>Marked fixed by {f.resolved.label}.</span>
              </>
            ) : (
              <>
                {f.severity === "error" ? <strong>Must fix: </strong> : null}
                {f.message}
                {f.labBlock !== undefined && notes.draftId && (
                  <a className="ml-1 whitespace-nowrap underline" href={`/admin/review/${notes.draftId}#${labBlockAnchor(f.labBlock)}`}>Lab transcript (block {f.labBlock})</a>
                )}
                {(f.severity === "error" || isLinkCheckNote(f.message)) && fixButton(`f${f.i}`, { message: f.message })}
              </>
            )}
          </li>
        ))}
      </ul>
      )}
      {writer.length > 0 && (
        <details className="mt-3 border-t border-amber-600/20 pt-2">
          <summary className="cursor-pointer">Writer&apos;s notes for the editor ({writer.length}): for information, nothing to fix</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-fg-muted">
            {writer.map((f) => (
              <li key={f.i}>{noteText(f.message)}</li>
            ))}
          </ul>
        </details>
      )}
      {error && <p role="alert" className="mt-2 font-medium text-danger">{error}</p>}
    </details>
  );
}
