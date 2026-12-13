"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";
import type { CrewNote } from "@/lib/seo-intel/handoff";

type Props = {
  postId: string;
  notes: { flags: CrewNote[]; incomplete: string | null; incompleteBlocks: boolean; incompleteFixedBy: string | null };
  /** Admins only: marking an error fixed lets the article through validation (D-198). */
  canResolve: boolean;
};

/**
 * The AI draft's notes above the editor. A "Must fix" error blocks validation and scheduling until a person fixes the
 * text and marks it fixed here; the item is then checked again at once (D-198, KAN-36).
 */
export function CrewNotes({ postId, notes, canResolve }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const total = notes.flags.length + (notes.incomplete ? 1 : 0);
  const resolve = async (key: string, body: { message: string } | { incomplete: true }) => {
    if (!window.confirm("Mark this fixed? Do it only after correcting the article: it no longer blocks validation or scheduling.")) return;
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
    <details open className="mb-4 rounded-lg border border-amber-600/30 bg-warning-soft p-3 text-sm text-warning-strong">
      <summary className="cursor-pointer font-medium">AI draft notes: check these before publishing ({total})</summary>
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
        {notes.flags.map((f, i) => (
          <li key={i}>
            {f.resolved ? (
              <>
                <span className="line-through decoration-1">{f.message}</span> <span>Marked fixed by {f.resolved.label}.</span>
              </>
            ) : (
              <>
                {f.severity === "error" ? <strong>Must fix: </strong> : null}
                {f.message}
                {f.severity === "error" && fixButton(`f${i}`, { message: f.message })}
              </>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-2 font-medium text-danger">{error}</p>}
    </details>
  );
}
