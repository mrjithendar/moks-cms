"use client";

import { useState } from "react";
import { Button } from "@/components/ui/form";
import type { OutputAction, OutputBlockView } from "@/lib/editorial/output-actions";

type Props = { postId: string; version: number; blocks: OutputBlockView[] };

const STATUS: Record<OutputBlockView["status"], string> = {
  recorded: "matches its lab recording",
  quoted: "quoted from a cited source",
  unrecorded: "no lab recording backs it",
  differs: "differs from its lab recording",
};

const LABEL: Record<OutputAction, string> = { insert: "Insert recorded output", record: "Record now", remove: "Remove block" };

const CONFIRM: Record<OutputAction, string> = {
  insert: "Replace this block with the recorded output? This changes the saved article: save your edits first.",
  record: "Run this command in the lab now and put its real output here? This changes the saved article: save your edits first. It can take a minute or two.",
  remove: "Remove this output block from the saved article? Save your edits first.",
};

/**
 * Command output blocks of an AI draft (D-202 check, D-206 actions). A block no lab recording backs, or one that differs
 * from it, blocks validation; each action fixes the saved article and marks that block's notes fixed.
 */
export function OutputBlocks({ postId, version, blocks }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = blocks.filter((b) => b.status === "unrecorded" || b.status === "differs");
  const act = async (b: OutputBlockView, action: OutputAction) => {
    if (!window.confirm(CONFIRM[action])) return;
    setBusy(`${b.index}:${action}`);
    setError(null);
    try {
      const res = await fetch(`/api/admin/posts/${postId}/output-blocks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index: b.index, action, baseVersion: version, firstLine: b.firstLine }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? `Request failed (${res.status}).`);
      // A full reload: the editor below loads the changed article (a soft refresh would keep its old text).
      window.location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(null);
    }
  };
  return (
    <details open={open.length > 0} className="mb-4 rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Command output blocks ({blocks.length}){open.length > 0 ? `: ${open.length} not backed by a lab recording` : ": all backed"}
      </summary>
      <ul className="mt-2 space-y-2">
        {blocks.map((b) => (
          <li key={b.index} className="rounded border border-border p-2">
            <code className="block truncate">{b.firstLine}</code>
            <span className={b.status === "recorded" || b.status === "quoted" ? "text-fg-muted" : "font-medium text-danger"}>
              Block {b.index + 1}: {STATUS[b.status]}
              {b.badLine ? ` (the line “${b.badLine.slice(0, 120)}” is not in it)` : ""}.
            </span>
            {b.command && <span className="block text-fg-muted">Command: <code>{b.command.slice(0, 200)}</code></span>}
            {b.recording && (b.status === "unrecorded" || b.status === "differs") && (
              <span className="block text-fg-muted">
                Recording {b.recording.id} (exit {b.recording.exitCode}, {b.recording.capturedAt}, by {b.recording.via}).
              </span>
            )}
            {(b.status === "unrecorded" || b.status === "differs") && (
              <span className="mt-1 flex flex-wrap gap-2">
                {b.actions.map((a) => (
                  <Button key={a} type="button" variant={a === "remove" ? "ghost" : "secondary"} size="sm" loading={busy === `${b.index}:${a}`} disabled={busy !== null} onClick={() => act(b, a)}>
                    {LABEL[a]}
                  </Button>
                ))}
              </span>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-2 font-medium text-danger">{error}</p>}
    </details>
  );
}
