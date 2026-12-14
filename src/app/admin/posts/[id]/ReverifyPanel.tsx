"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";
import type { ReverifyResult, ReverifyStatus } from "@/lib/editorial/reverify";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "");

/** A command's first line as readers see it: KAN-126's session tags (`# lab:session=…`) are not in the article. */
export function readerLine(command: string): string {
  const tag = /^[ \t]*#[ \t]*lab:(?:session|background|wait|export)\b/;
  return command.split("\n").filter((l) => !tag.test(l)).map((l) => l.replace(/[ \t]+#[ \t]*lab:(?:session|background|wait|export)\b.*$/, "").trim()).find(Boolean) ?? "";
}

/** Where a result ran: its mode, and since D-299 its block and session. */
export function where(r: Pick<ReverifyResult, "mode" | "block" | "session">): string {
  return [r.mode, r.block != null ? `block ${r.block}` : "", r.session ? `session ${r.session}` : ""].filter(Boolean).join(", ");
}

/** The line that says where the post's re-verification is. Pure, so it is tested without rendering. */
export function reverifyLine(s: ReverifyStatus): string {
  const n = `${s.commands} lab-verified command${s.commands === 1 ? "" : "s"}`;
  if (s.running) return `Re-verifying ${n} in the lab now.`;
  if (s.requestedAt && !s.running) return `Re-verify asked for at ${when(s.requestedAt)}: the next run takes this post first.`;
  if (s.verdict === "broken") return `Broken since ${when(s.brokenSince)}: a command that passed the lab before fails now. The live post is unchanged; fix the article, then press Re-verify.`;
  if (s.verdict === "passed") return `${n}: still working at the last check (${when(s.checkedAt)}). Checked again every week.`;
  if (s.verdict === "unchecked") return `${n}: the last check (${when(s.checkedAt)}) could not run them in the lab${s.note ? ` (${s.note})` : ""}.`;
  return `${n}: not re-verified yet. Each published post is checked once a week.`;
}

/**
 * Weekly re-verification of a published post (D-291, KAN-131): the last check, what broke, and Re-verify, which runs the
 * post's lab-verified commands again before any post the weekly round would take. Admins only.
 */
export function ReverifyPanel({ postId, status }: { postId: string; status: ReverifyStatus }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const broken = status.verdict === "broken";
  const failures = status.results.filter((r) => r.outcome === "broken");
  const run = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/posts/${postId}/reverify`, { method: "POST" });
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) throw new Error(j.error ?? `Request failed (${res.status}).`);
      setMessage(j.message ?? null);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="Lab re-verification"
      data-reverify={status.verdict ?? "never"}
      className={`mb-4 rounded-lg border p-3 text-sm ${broken ? "border-danger/40 bg-danger-soft text-danger-strong" : "border-line bg-surface-muted text-fg"}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1">
          <strong className="font-semibold">Lab re-verification</strong> · {reverifyLine(status)}
        </p>
        <Button type="button" variant="secondary" size="sm" loading={busy} disabled={busy || status.running || status.commands === 0} onClick={run}>
          Re-verify
        </Button>
      </div>
      {broken && failures.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {failures.map((f, i) => (
            <li key={i} className="[overflow-wrap:anywhere]">
              <code>{readerLine(f.command).slice(0, 200)}</code> ({where(f)}): {f.reason.slice(0, 400)}
            </li>
          ))}
        </ul>
      )}
      {message && <p role="status" className="mt-2 text-xs">{message}</p>}
      {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    </section>
  );
}
